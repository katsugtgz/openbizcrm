/**
 * Worker WhatsApp — script runnable `bun src/lib/whatsapp/worker.ts`.
 * Menguras outbox queued per org (satu atau banyak via WORKER_ORG_IDS) dan
 * menandai sent/failed via service. Retry otomatis sampai batas attempts
 * dengan backoff eksponensial, reclaim sekali saat start untuk baris
 * `sending` yatim piatu.
 * Transport: `baileys` (socket nyata dari ./baileys, dimuat hanya di main)
 * atau `stub` (selalu sukses, hanya NODE_ENV=development).
 * Guarded main: `import` dari kode lain tidak menjalankan loop.
 *
 * Hardening cubic:
 *  - P1 (:29): tiap baris diklaim atomik (claimOutbox -> status `sending`)
 *    sebelum sender dipanggil. Worker konkuren atau crash sebelum resolve
 *    tidak lagi mengirim pesan yang sama dua kali.
 *  - P0 (:70): guarded main fail-closed di luar development — tanpa sender
 *    nyata disuntikkan, worker tidak boleh start dengan stubSender (stub
 *    menandai semua pesan `sent` tanpa kirim nyata).
 *  - pr10: sender menerima AbortSignal (timeout membatalkan kiriman);
 *    resolve yang gagal melepas klaim (releaseClaimedOutbox) agar baris
 *    tidak yatim di `sending`; reclaim ber-lease (lihat service).
 */
import {
  claimOutbox,
  listQueuedOutbox,
  reclaimStuckOutbox,
  recordWorkerHeartbeat,
  releaseClaimedOutbox,
  requireSession,
  resolveOutbox,
} from "./service";

/** Batas tunggu satu pengiriman sebelum dianggap gagal (lalu di-retry). */
export const SENDER_TIMEOUT_MS = 30_000;

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Batalkan kiriman SEBELUM resolve gagal (cubic pr10 worker:35):
          // tanpa ini send yang timeout tetap selesai setelah resolve
          // menandai failed, lalu retry mengirim duplikat.
          onTimeout?.();
          reject(new Error(`${label} timeout setelah ${ms}ms`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type WaSender = (
  phone: string,
  message: string,
  signal?: AbortSignal,
) => Promise<{ ok: boolean; error?: string }>;

/** Stub dev: selalu sukses. Baileys asli menggantikan via injeksi. */
export const stubSender: WaSender = async () => ({ ok: true });

/** Tidur yang bisa dibatalkan: resolve lebih awal saat `signal` dibatalkan. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** Jeda retry pertama (percobaan ke-2) dan plafonnya. */
const RETRY_BASE_MS = 10_000;
const RETRY_MAX_MS = 60_000;

/**
 * Backoff retry eksponensial (issue #22): baris yang sudah gagal `attempts`
 * kali menunggu baseMs * 2^(attempts-1), dibatasi maxMs. Tanpa ini socket
 * yang mati 25 detik menghabiskan seluruh 5 percobaan (poll 5 detik).
 * attempts 0 = baseMs (tidak membagi dua).
 */
export function computeRetryBackoffMs(
  attempts: number,
  baseMs: number,
  maxMs: number,
): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempts - 1));
}

/**
 * Satu putaran drain: proses queued org, kembalikan jumlah diproses.
 * Pacing (story 83, penegakan rate limit blast): `maxMessagesPerDrain`
 * membatasi pesan per putaran, `minIntervalMs` menjeda antar-kirim
 * (tidak sebelum kirim pertama). Blast memakai
 * minIntervalMs = blastIntervalMs(BLAST_DEFAULT_RATE_PER_MINUTE).
 */
export async function drainOutbox(
  userId: string,
  orgId: string,
  sender: WaSender = stubSender,
  opts: {
    senderTimeoutMs?: number;
    maxMessagesPerDrain?: number;
    minIntervalMs?: number;
    /** Backoff retry (lihat computeRetryBackoffMs). */
    retryBaseMs?: number;
    retryMaxMs?: number;
    /** Membatalkan jeda; drain berhenti sebelum baris berikutnya. */
    signal?: AbortSignal;
  } = {},
): Promise<number> {
  const allQueued = await listQueuedOutbox(orgId);
  const queued =
    opts.maxMessagesPerDrain !== undefined
      ? allQueued.slice(0, Math.max(opts.maxMessagesPerDrain, 0))
      : allQueued;
  const timeoutMs = opts.senderTimeoutMs ?? SENDER_TIMEOUT_MS;
  const intervalMs = opts.minIntervalMs ?? 0;
  const retryBaseMs = opts.retryBaseMs ?? RETRY_BASE_MS;
  const retryMaxMs = opts.retryMaxMs ?? RETRY_MAX_MS;
  let processed = 0;
  for (const row of queued) {
    if (opts.signal?.aborted) break;
    // Retry menunggu backoff SEBELUM klaim: lease tidak terpotong selama
    // menunggu. Backoff DIJUMLAH dengan pacing, bukan menggantikannya, supaya
    // jeda antar-kirim minimal tetap terjaga.
    // ponytail: menunggu di dalam drain menahan baris lain/org lain selama
    // backoff (maks. retryMaxMs); bila antrean ramai, pindah ke penjadwalan
    // "coba lagi setelah" (kolom not-before) di sisi service.
    const backoffMs =
      row.attempts > 0
        ? computeRetryBackoffMs(row.attempts, retryBaseMs, retryMaxMs)
        : 0;
    if (processed > 0 && intervalMs > 0) {
      await sleep(intervalMs + backoffMs, opts.signal);
    } else if (backoffMs > 0) {
      await sleep(backoffMs, opts.signal);
    }
    if (opts.signal?.aborted) break;
    let claimedRowId: string | null = null;
    const claimToken = crypto.randomUUID();
    try {
      // Klaim atomik + fencing token (M21): hanya pemegang klaim aktif yang
      // boleh me-resolve atau melepaskan baris ini.
      const claimed = await claimOutbox(orgId, row.id, claimToken);
      if (!claimed) continue; // diambil worker lain / sudah terminal
      claimedRowId = row.id;
      const sendAborter = new AbortController();
      let result: { ok: boolean; error?: string };
      try {
        result = await withTimeout(
          sender(row.phone, row.message, sendAborter.signal),
          timeoutMs,
          "pengiriman WA",
          () => sendAborter.abort(),
        );
      } catch (e) {
        result = {
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        };
      }
      await resolveOutbox(
        userId,
        orgId,
        { id: row.id, ...result },
        { claimToken },
      );
      processed += 1;
    } catch (e) {
      // Satu baris busuk (DB blip saat claim/resolve) tidak boleh
      // menghentikan drain sisanya — putaran berikut mencoba lagi.
      console.error("[wa-worker] baris gagal diproses, lanjut:", {
        rowId: row.id,
        error: e,
      });
      if (claimedRowId) {
        // Resolve gagal setelah klaim: lepas kembali ke queued (atau terminal
        // failed bila jatah habis, H11) hanya bila claimToken masih cocok (M21).
        try {
          await releaseClaimedOutbox(orgId, claimedRowId, claimToken);
        } catch {
          // DB masih down — reclaim lease saat start berikut memulihkan.
        }
      }
    }
  }
  return processed;
}

/**
 * Loop polling; interval ms. Berhenti via AbortSignal (jeda ikut terpotong,
 * kiriman yang sedang berjalan tetap selesai dulu). Multi-org: satu proses
 * bisa menguras beberapa org per putaran (WORKER_ORG_IDS), tiap org dengan
 * sender sendiri lewat `senderForOrg` (satu socket Baileys per org).
 */
export async function runWorker(
  userId: string,
  orgId: string | string[],
  opts: {
    intervalMs?: number;
    signal?: AbortSignal;
    /** Sender untuk semua org; diabaikan bila `senderForOrg` diisi. */
    sender?: WaSender;
    /** Sender per org (socket Baileys satu per org). */
    senderForOrg?: (orgId: string) => WaSender;
    /** Sesi Baileys per org untuk sinkronisasi kontrol disconnect/request_qr (H12). */
    sessionForOrg?: (orgId: string) =>
      | {
          pause: () => Promise<void>;
          resume: () => Promise<void>;
        }
      | undefined;
    senderTimeoutMs?: number;
    minIntervalMs?: number;
    maxMessagesPerDrain?: number;
    retryBaseMs?: number;
    retryMaxMs?: number;
  } = {},
): Promise<void> {
  const orgIds = Array.isArray(orgId) ? orgId : [orgId];
  // Pemulihan crash sekali saat start: baris `sending` yatim piatu. Tiap org
  // memakai transaksi + advisory lock sendiri, jadi bisa dijalankan bersamaan.
  await Promise.all(
    orgIds.map(async (id) => {
      try {
        const n = await reclaimStuckOutbox(id);
        if (n > 0)
          console.log(`[wa-worker] reclaim ${n} baris sending org=${id}`);
      } catch (e) {
        console.error("[wa-worker] reclaim gagal:", e);
      }
    }),
  );
  const intervalMs = opts.intervalMs ?? 5_000;
  while (!opts.signal?.aborted) {
    for (const id of orgIds) {
      if (opts.signal?.aborted) break;
      try {
        // H12 + L11: Rekam heartbeat worker dan sinkronkan desiredStatus admin
        // (disconnect -> tutup socket & skip drain; connected -> resume pairing/socket).
        let skipDrain = false;
        if (typeof recordWorkerHeartbeat === "function") {
          const ctrl = await recordWorkerHeartbeat(id).catch(() => null);
          const sess = opts.sessionForOrg?.(id);
          if (ctrl?.desiredStatus === "disconnected") {
            skipDrain = true;
            if (sess) await sess.pause();
          } else if (ctrl?.desiredStatus === "connected" && sess) {
            await sess.resume();
          }
        }
        if (skipDrain) continue;
        await drainOutbox(userId, id, opts.senderForOrg?.(id) ?? opts.sender, {
          senderTimeoutMs: opts.senderTimeoutMs,
          minIntervalMs: opts.minIntervalMs,
          maxMessagesPerDrain: opts.maxMessagesPerDrain,
          retryBaseMs: opts.retryBaseMs,
          retryMaxMs: opts.retryMaxMs,
          signal: opts.signal,
        });
      } catch (e) {
        // DB blip transien: catat, lanjut org/putaran berikut — jangan exit.
        console.error("[wa-worker] drain gagal, coba lagi putaran berikut:", e);
      }
    }
    await sleep(intervalMs, opts.signal);
  }
}

export type WorkerTransport = "baileys" | "stub";

/**
 * Pilih transport worker dari env (issue #22). Fail-closed: stub hanya sah
 * dengan NODE_ENV=development eksplisit. Tanpa itu pesan akan ditandai
 * `sent` tanpa terkirim. Bun tidak mengisi NODE_ENV untuk `bun run`, jadi
 * dev yang ingin stub harus menyetelnya sendiri.
 */
export function resolveWorkerTransport(
  env: Record<string, string | undefined>,
): WorkerTransport {
  const transport = env.WA_TRANSPORT;
  if (transport && transport !== "baileys" && transport !== "stub") {
    throw new Error(
      `[wa-worker] WA_TRANSPORT tidak dikenal: "${transport}" (guna: baileys | stub).`,
    );
  }
  if (transport === "stub") {
    if (env.NODE_ENV === "development") return "stub";
    throw new Error(
      "[wa-worker] WA_TRANSPORT=stub hanya sah dengan NODE_ENV=development. " +
        "Stub menandai pesan `sent` tanpa mengirim. Hapus WA_TRANSPORT di " +
        "staging/produksi, atau set NODE_ENV=development untuk dry-run.",
    );
  }
  if (
    transport === "baileys" ||
    env.WA_AUTH_DIR ||
    env.NODE_ENV !== "development"
  ) {
    return "baileys";
  }
  return "stub";
}

/** Pacing antar-kirim bawaan worker: WA_MIN_INTERVAL_MS (angka > 0) atau 3000. */
export function resolveMinIntervalMs(
  env: Record<string, string | undefined>,
): number {
  const parsed = Number(env.WA_MIN_INTERVAL_MS);
  // Nilai tidak sah (0, negatif, bukan angka) kembali ke bawaan: tanpa
  // pacing = pelanggaran ban-risk (docs/whatsapp-rollout.md).
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3_000;
}

// ---------------- guarded main ----------------
const isMain =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1]!.split(/[\\/]/).pop()!);

if (isMain) {
  main().catch((e) => {
    // Praktis hanya kesalahan konfigurasi yang sampai ke sini: pesan saja, tanpa stack.
    console.error(
      e instanceof Error ? e.message : `[wa-worker] fatal: ${String(e)}`,
    );
    process.exit(1);
  });
}

async function main(): Promise<void> {
  const userId = process.env.WORKER_USER_ID;
  const orgIds = (process.env.WORKER_ORG_IDS ?? process.env.WORKER_ORG_ID ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!userId || orgIds.length === 0) {
    console.error(
      "[wa-worker] Set WORKER_USER_ID dan WORKER_ORG_ID (atau " +
        "WORKER_ORG_IDS koma-pisah; internal UUID, bukan id sesi WorkOS).",
    );
    process.exit(1);
  }
  // Transport bisa melempar (stub di luar development, nilai tak dikenal):
  // fail-closed, worker menolak start.
  const transport = resolveWorkerTransport(process.env);
  const shutdown = new AbortController();
  const onSignal = (signal: NodeJS.Signals) => {
    console.log(`[wa-worker] menerima ${signal}, menghentikan drain...`);
    shutdown.abort();
  };
  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));

  if (transport === "stub") {
    // Dry-run dev: semua pesan ditandai `sent` tanpa terkirim.
    console.log(
      `[wa-worker] drain loop org=${orgIds.join(",")} interval=5s (stub dev)`,
    );
    await runWorker(userId, orgIds, { signal: shutdown.signal });
    process.exit(0);
  }

  const authDir = process.env.WA_AUTH_DIR;
  if (!authDir) {
    console.error(
      "[wa-worker] mode baileys membutuhkan WA_AUTH_DIR (folder creds " +
        "WhatsApp per org). Untuk dry-run stub: NODE_ENV=development " +
        "bun run wa:worker.",
    );
    process.exit(1);
  }
  // Dimuat malas: modul `baileys` hanya masuk ke proses worker, tidak ke
  // bundle Next.js maupun unit test yang mengimpor file ini.
  const { createBaileysSender, createBaileysSession } =
    await import("./baileys");
  const sessions = new Map<string, import("./baileys").BaileysSession>();
  for (const orgId of orgIds) {
    // H12: Respect admin disconnect across worker restarts — never auto-open
    // a socket before checking desiredStatus in DB.
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sambungan socket WhatsApp satu per satu: login paralel berisiko dibatasi WhatsApp
    const existing = await requireSession(orgId).catch(() => null);
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sambungan socket WhatsApp satu per satu: login paralel berisiko dibatasi WhatsApp
    sessions.set(
      orgId,
      await createBaileysSession({
        orgId,
        userId,
        authDir,
        startPaused: existing?.desiredStatus === "disconnected",
      }),
    );
  }
  const minIntervalMs = resolveMinIntervalMs(process.env);
  console.log(
    `[wa-worker] drain loop org=${orgIds.join(",")} interval=5s ` +
      `pacing=${minIntervalMs}ms (baileys)`,
  );
  await runWorker(userId, orgIds, {
    signal: shutdown.signal,
    minIntervalMs,
    senderForOrg: (orgId) => createBaileysSender(sessions.get(orgId)!),
    sessionForOrg: (orgId) => sessions.get(orgId),
  });
  await Promise.all(
    [...sessions.values()].map((s) =>
      s.stop().catch((e) => console.error("[wa-worker] stop sesi gagal:", e)),
    ),
  );
  process.exit(0);
}
