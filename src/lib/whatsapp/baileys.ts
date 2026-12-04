/**
 * PERINGATAN BAN-RISK (story 84, keputusan accepted-risk #11 R3): socket di
 * file ini memakai koneksi WhatsApp non-resmi. Nomor bisnis berisiko
 * dibatasi atau diban, terutama saat volume tiba-tiba. Aturan:
 *  1. `sock.sendMessage` dipanggil HANYA oleh `createBaileysSender`, yaitu
 *     sender yang disuntikkan ke `runWorker`. Semua kiriman lewat outbox
 *     (klaim atomik + pacing).
 *  2. Handler pesan masuk tidak pernah menembak socket langsung. Balasan
 *     auto-reply masuk outbox lewat `enqueueWhatsappMessage`.
 * Baca docs/whatsapp-rollout.md sebelum mengubah laju kirim.
 *
 * Modul `baileys` dimuat malas di `createRealBaileysSocket`. File ini aman
 * diimpor unit test (socket disuntik) dan `baileys` tidak masuk ke bundle
 * Next.js selama route tidak mengimpor file ini atau worker.ts.
 */
import path from "node:path";
import type {
  BaileysEventMap,
  ConnectionState,
  WAMessage,
  WASocket,
} from "baileys";
import { findAutoReply } from "./auto-reply";
import { WHATSAPP_TRANSITIONS, type WhatsappStatus } from "./session-state";
import {
  enqueueWhatsappMessage,
  requireSession,
  transitionWhatsappSession,
  updateSessionQr,
} from "./service";
import { computeRetryBackoffMs, sleep, type WaSender } from "./worker";

/** `DisconnectReason.loggedOut` dari baileys: sesi dicabut. */
const LOGGED_OUT_STATUS_CODE = 401;
/**
 * `DisconnectReason.connectionReplaced` dari baileys: creds yang sama dipakai
 * socket lain. Menyambung ulang di sini berarti dua proses saling
 * menggantikan tanpa akhir, jadi sesi berhenti sampai operator ikut campur.
 */
const CONNECTION_REPLACED_STATUS_CODE = 440;

/** Jeda sambung ulang pertama dan plafonnya. */
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 60_000;

/** Error sender saat socket tidak siap kirim. Aman untuk retry. */
export const SOCKET_DISCONNECTED_ERROR = "Socket WhatsApp terputus.";
const SEND_ABORTED_ERROR = "Pengiriman dibatalkan sebelum dikirim.";
const INVALID_PHONE_ERROR = "Nomor WhatsApp tidak valid.";

/**
 * Bagian socket Baileys yang dipakai sesi; unit test menyuntik socket palsu.
 * `ev` memakai tipe asli supaya nama event dan bentuk payload diperiksa
 * compiler.
 */
export interface BaileysSocketLike {
  readonly user?: { id?: string } | null;
  sendMessage(jid: string, content: { text: string }): Promise<unknown>;
  end(error?: Error): Promise<void> | void;
  ev: Pick<WASocket["ev"], "on">;
}

/** Pabrik socket. Socket nyata menyimpan creds di bawah `authDir/orgId`. */
export type BaileysSocketFactory = (
  authDir: string,
  orgId: string,
) => Promise<BaileysSocketLike>;

/**
 * Normalkan nomor lokal ke JID pengguna: `08...`, `+628...`, `628...` menjadi
 * `628...@s.whatsapp.net` (aturan `0` menjadi `62` sama dengan
 * `normalizePhone` di notify.ts). Null bila bukan 7-16 digit: baris outbox
 * hanya divalidasi tidak-kosong, nomor rusak tidak boleh sampai ke socket.
 */
export function phoneToJid(phone: string): string | null {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  return /^\d{7,16}$/.test(digits) ? `${digits}@s.whatsapp.net` : null;
}

/**
 * Nomor telepon dari JID pengguna, dengan atau tanpa device id
 * (`6281234567890:12@s.whatsapp.net`). Hanya JID `@s.whatsapp.net` yang
 * berupa nomor. Grup, LID, newsletter, dan broadcast mengembalikan null supaya
 * id-nya tidak tertukar dengan nomor telepon orang.
 */
export function jidToPhone(jid: string | null | undefined): string | null {
  const [user, server] = (jid ?? "").split("@");
  if (server !== "s.whatsapp.net") return null;
  const digits = user.split(":")[0] ?? "";
  return /^\d+$/.test(digits) ? digits : null;
}

/**
 * Langkah transisi dari satu status ke status lain, mengikuti graf di
 * `WHATSAPP_TRANSITIONS`. Event socket bisa datang saat status di DB sudah
 * tidak sesuai (mis. `open` langsung dari `disconnected` lewat creds yang
 * tersimpan), jadi worker berjalan lewat jalur yang sah dan tidak pernah
 * meminta lompatan yang ditolak mesin status.
 */
export function transitionPath(
  from: WhatsappStatus,
  to: WhatsappStatus,
): WhatsappStatus[] {
  if (from === to) return [];
  const seen = new Set<WhatsappStatus>([from]);
  let frontier: WhatsappStatus[][] = [[from]];
  while (frontier.length > 0) {
    const next: WhatsappStatus[][] = [];
    for (const path of frontier) {
      for (const step of WHATSAPP_TRANSITIONS.get(path[path.length - 1]!) ??
        []) {
        if (seen.has(step)) continue;
        const extended = [...path, step];
        if (step === to) return extended.slice(1);
        seen.add(step);
        next.push(extended);
      }
    }
    frontier = next;
  }
  return [];
}

/** Kode putus dari error gaya Boom (`error.output.statusCode`). */
function disconnectStatusCode(error: unknown): number | undefined {
  return (error as { output?: { statusCode?: number } } | null | undefined)
    ?.output?.statusCode;
}

/** Tipe logger yang diterima `makeWASocket` (ILogger tidak diekspor dari root baileys). */
type BaileysLogger = NonNullable<
  Parameters<(typeof import("baileys"))["default"]>[0]["logger"]
>;

/** Logger senyap untuk Baileys: hanya warn dan error ke console. Bawaan baileys mencatat tiap pesan. */
const quietLogger: BaileysLogger = {
  level: "warn",
  child: () => quietLogger,
  trace() {},
  debug() {},
  info() {},
  warn: console.warn,
  error: console.error,
};

/**
 * Kode putus dipakai sebagai konstanta supaya `baileys` tidak pernah dimuat
 * di unit test. Nilainya dicek saat socket nyata pertama dibuat: bila baileys
 * mengubah enum, worker menolak jalan daripada menyambung ulang tanpa akhir
 * pada sesi yang sudah dicabut.
 */
function assertDisconnectReasons(
  reason: typeof import("baileys").DisconnectReason,
): void {
  if (
    reason.loggedOut !== LOGGED_OUT_STATUS_CODE ||
    reason.connectionReplaced !== CONNECTION_REPLACED_STATUS_CODE
  ) {
    throw new Error(
      `[wa-baileys] DisconnectReason baileys berubah (loggedOut=${reason.loggedOut}, ` +
        `connectionReplaced=${reason.connectionReplaced}). Perbarui konstanta di src/lib/whatsapp/baileys.ts.`,
    );
  }
}

/** Pabrik bawaan: `makeWASocket` + `useMultiFileAuthState`, creds per org. */
export const createRealBaileysSocket: BaileysSocketFactory = async (
  authDir,
  orgId,
) => {
  const {
    default: makeWASocket,
    useMultiFileAuthState: loadAuthState,
    makeCacheableSignalKeyStore,
    DisconnectReason,
  } = await import("baileys");
  assertDisconnectReasons(DisconnectReason);
  const { state, saveCreds } = await loadAuthState(path.join(authDir, orgId));
  const sock = makeWASocket({
    logger: quietLogger,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, quietLogger),
    },
    syncFullHistory: false,
  });
  sock.ev.on("creds.update", saveCreds);
  return sock;
};

export interface BaileysSession {
  readonly orgId: string;
  /** Koneksi WhatsApp sudah "open" dan aman untuk kirim. */
  isConnected(): boolean;
  /** Socket yang siap kirim. Null kecuali `isConnected()`. */
  readonly socket: BaileysSocketLike | null;
  /**
   * Jeda sesi atas perintah admin (disconnect): tutup socket & tahan reconnect
   * tanpa mematikan proses worker agar `resume()` (request_qr) bisa menyambung lagi (H12).
   */
  pause(): Promise<void>;
  /** Lanjutkan / buka ulang socket saat admin meminta pairing QR (H12). */
  resume(): Promise<void>;
  /**
   * Hentikan tanpa logout (creds tetap tersimpan, start berikutnya
   * tersambung tanpa QR): batalkan sambung ulang, tutup socket, set status
   * sesi `disconnected`.
   */
  stop(): Promise<void>;
}

export interface BaileysSessionOptions {
  orgId: string;
  /** WORKER_USER_ID. Mutasi sesi dan outbox di service dijaga per-org. */
  userId: string;
  /** Folder induk creds. Socket nyata menyimpan satu folder per org. */
  authDir: string;
  /** Suntikan untuk unit test. Bawaan: socket Baileys asli. */
  createSocket?: BaileysSocketFactory;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** Mulai dalam status jeda (admin desiredStatus === 'disconnected', H12). */
  startPaused?: boolean;
}

type ResolvedSessionOptions = Required<
  Omit<BaileysSessionOptions, "startPaused">
> & {
  startPaused: boolean;
};

class BaileysSessionImpl implements BaileysSession {
  readonly orgId: string;
  private readonly opts: ResolvedSessionOptions;
  /** Socket hidup, termasuk yang masih connecting. Menentukan event mana yang dipercaya. */
  private sock: BaileysSocketLike | null = null;
  private open = false;
  private adminPaused = false;
  private connecting = false;
  private attempts = 0;
  private readonly controller = new AbortController();
  private pauseController: AbortController | null = null;
  /**
   * Event diproses satu per satu: tiap event membaca status lalu menulis
   * (read-modify-write), jadi dua event yang tumpang tindih bisa memakai
   * status yang sudah basi.
   */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(opts: ResolvedSessionOptions) {
    this.opts = opts;
    this.orgId = opts.orgId;
    this.adminPaused = opts.startPaused;
  }

  isConnected(): boolean {
    return this.open && this.sock !== null;
  }

  get socket(): BaileysSocketLike | null {
    return this.isConnected() ? this.sock : null;
  }

  /** Upaya sambung pertama. Selesai setelah socket dibuat atau gagal; kegagalan dicoba ulang di latar. */
  start(): Promise<void> {
    if (this.adminPaused) return Promise.resolve();
    return this.connect();
  }

  async pause(): Promise<void> {
    if (this.adminPaused && !this.sock) return;
    this.adminPaused = true;
    this.pauseController?.abort();
    const sock = this.sock;
    this.sock = null;
    this.open = false;
    if (sock) {
      await Promise.resolve(sock.end(undefined)).catch(() => {});
    }
    await this.chain;
  }

  async resume(): Promise<void> {
    if (this.controller.signal.aborted) return;
    if (!this.adminPaused && (this.sock || this.connecting)) return;
    this.adminPaused = false;
    this.attempts = 0;
    if (!this.sock && !this.connecting) {
      await this.connect();
    }
  }

  async stop(): Promise<void> {
    this.controller.abort();
    this.pauseController?.abort();
    const sock = this.sock;
    if (sock) {
      await Promise.resolve(sock.end(undefined)).catch(() => {});
      // end() biasanya memicu event `close`; panggilan ini untuk socket yang tidak memicunya.
      this.onSocketClosed(sock, undefined);
    }
    await this.chain;
  }

  private async connect(): Promise<void> {
    if (this.controller.signal.aborted || this.adminPaused || this.connecting) {
      return;
    }
    this.connecting = true;
    try {
      const sock = await this.opts.createSocket(this.opts.authDir, this.orgId);
      if (this.controller.signal.aborted || this.adminPaused) {
        // stop()/pause() datang saat socket sedang dibuat: jangan tinggalkan socket yatim.
        await Promise.resolve(sock.end(undefined)).catch(() => {});
        return;
      }
      this.sock = sock;
      sock.ev.on("connection.update", (update: Partial<ConnectionState>) =>
        this.onConnectionUpdate(sock, update),
      );
      sock.ev.on("messages.upsert", (arg: BaileysEventMap["messages.upsert"]) =>
        this.onMessagesUpsert(sock, arg),
      );
    } catch (error) {
      console.error(
        `[wa-baileys] socket gagal dibuat org=${this.orgId}:`,
        error,
      );
      if (!this.adminPaused) void this.reconnect();
    } finally {
      this.connecting = false;
    }
  }

  private onConnectionUpdate(
    sock: BaileysSocketLike,
    update: Partial<ConnectionState>,
  ): void {
    if (sock !== this.sock || this.adminPaused) return; // event dari socket yang sudah diganti/dipause
    const { qr, connection, lastDisconnect } = update;
    if (qr) {
      this.enqueue(() => this.saveQr(qr));
    } else if (connection === "open") {
      this.open = true;
      this.attempts = 0;
      const phone = jidToPhone(sock.user?.id);
      this.enqueue(() => this.apply("connected", { phone }));
    } else if (connection === "close") {
      this.onSocketClosed(sock, lastDisconnect?.error);
    } else if (connection === "connecting") {
      // Hanya `qr` ke `connecting` yang sah. `connecting` pertama dari
      // `disconnected` dibiarkan: jalur ke `connecting` dari sana lewat `qr`,
      // dan QR asli menyusul. Tanpa itu status sempat `qr` tanpa payload.
      this.enqueue(async () => {
        if ((await requireSession(this.orgId)).status === "qr") {
          await this.apply("connecting");
        }
      });
    }
  }

  private onSocketClosed(sock: BaileysSocketLike, error: unknown): void {
    if (sock !== this.sock) return;
    // Tandai tidak tersedia lebih dulu (sinkron), sebelum tulisan DB: sender
    // yang datang sekarang wajib gagal cepat, bukan menunggu socket mati.
    this.sock = null;
    this.open = false;
    this.enqueue(() => this.apply("disconnected"));

    const code = disconnectStatusCode(error);
    if (code === LOGGED_OUT_STATUS_CODE) {
      console.error(
        `[wa-baileys] sesi org=${this.orgId} dicabut (loggedOut). Tidak menyambung ulang. ` +
          `Hapus folder creds org ini di WA_AUTH_DIR lalu restart worker untuk memindai QR baru.`,
      );
      return;
    }
    if (code === CONNECTION_REPLACED_STATUS_CODE) {
      console.error(
        `[wa-baileys] sesi org=${this.orgId} digantikan koneksi lain (connectionReplaced): ` +
          `creds yang sama dipakai proses lain. Tidak menyambung ulang.`,
      );
      return;
    }
    if (!this.controller.signal.aborted && !this.adminPaused) {
      void this.reconnect();
    }
  }

  /** Jeda eksponensial (dibatasi), lalu sambung lagi. */
  private async reconnect(): Promise<void> {
    if (this.adminPaused || this.controller.signal.aborted) return;
    this.attempts += 1;
    const delayMs = computeRetryBackoffMs(
      this.attempts,
      this.opts.reconnectBaseMs,
      this.opts.reconnectMaxMs,
    );
    console.warn(
      `[wa-baileys] org=${this.orgId}: menyambung ulang (percobaan ${this.attempts}) dalam ${delayMs}ms`,
    );
    this.pauseController = new AbortController();
    const onStop = () => this.pauseController?.abort();
    this.controller.signal.addEventListener("abort", onStop, { once: true });
    try {
      await sleep(delayMs, this.pauseController.signal);
    } finally {
      this.controller.signal.removeEventListener("abort", onStop);
    }
    if (!this.controller.signal.aborted && !this.adminPaused) {
      await this.connect();
    }
  }

  /** Antre tugas async; gagal diproses dicatat, event berikutnya tetap jalan. */
  private enqueue(task: () => Promise<unknown>): void {
    this.chain = this.chain
      .then(task)
      .catch((error) =>
        console.error(
          `[wa-baileys] event gagal diproses org=${this.orgId}:`,
          error,
        ),
      );
  }

  /** Bawa status sesi ke `target` lewat jalur transisi yang sah (`transitionPath`). */
  private async apply(
    target: WhatsappStatus,
    extra?: { qrCode?: string; phone?: string | null },
  ): Promise<void> {
    const current = await requireSession(this.orgId);
    if (target !== "disconnected" && current.desiredStatus === "disconnected") {
      return;
    }
    for (const step of transitionPath(current.status, target)) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- transisi status berantai: tiap langkah mensyaratkan status hasil langkah sebelumnya
      await transitionWhatsappSession(
        this.opts.userId,
        this.orgId,
        step,
        extra,
      );
    }
  }

  private async saveQr(qrCode: string): Promise<void> {
    // QR diperbarui tiap ~20 detik selama menunggu scan. `qr` ke `qr` bukan
    // transisi sah, jadi saat status sudah `qr` hanya payload QR yang ditulis.
    const current = await requireSession(this.orgId);
    if (current.desiredStatus === "disconnected") return;
    if (current.status === "qr") {
      await updateSessionQr(this.orgId, qrCode);
      return;
    }
    await this.apply("qr", { qrCode });
  }

  private onMessagesUpsert(
    sock: BaileysSocketLike,
    arg: BaileysEventMap["messages.upsert"],
  ): void {
    if (sock !== this.sock || arg.type !== "notify") return;
    for (const msg of arg.messages ?? []) {
      this.enqueue(() => this.autoReply(msg));
    }
  }

  private async autoReply(msg: WAMessage): Promise<void> {
    if (msg.key?.fromMe) return;
    // Chat beralamat LID menyimpan nomor di remoteJidAlt. JID yang bukan
    // `@s.whatsapp.net` (grup, LID tanpa nomor, newsletter, broadcast) bukan
    // nomor telepon dan dilewati oleh jidToPhone.
    const phone = jidToPhone(msg.key.remoteJidAlt || msg.key.remoteJid);
    const text =
      msg.message?.conversation ?? msg.message?.extendedTextMessage?.text;
    if (!phone || !text?.trim()) return;
    const hit = await findAutoReply(this.orgId, text);
    if (!hit) return;
    // ponytail: balasan tombol/list (buttonResponseMessage dan sejenisnya)
    // belum dievaluasi; tambahkan bila aturan auto-reply perlu menargetkannya.
    await enqueueWhatsappMessage(this.opts.userId, this.orgId, {
      phone,
      message: hit.reply,
    });
  }
}

/**
 * Satu socket Baileys per org. Selesai setelah upaya sambung pertama
 * (kegagalan dicoba ulang di latar dengan backoff), bukan setelah
 * tersambung: status sesi mengikuti event socket.
 */
export async function createBaileysSession(
  opts: BaileysSessionOptions,
): Promise<BaileysSession> {
  const session = new BaileysSessionImpl({
    ...opts,
    createSocket: opts.createSocket ?? createRealBaileysSocket,
    reconnectBaseMs: opts.reconnectBaseMs ?? RECONNECT_BASE_MS,
    reconnectMaxMs: opts.reconnectMaxMs ?? RECONNECT_MAX_MS,
    startPaused: opts.startPaused ?? false,
  });
  await session.start();
  return session;
}

/**
 * Sender worker untuk satu sesi. Gagal cepat tanpa menyentuh socket saat
 * sesi tidak tersambung atau kiriman sudah dibatalkan, supaya baris outbox
 * aman dicoba ulang.
 */
export function createBaileysSender(session: BaileysSession): WaSender {
  return async (phone, message, signal) => {
    if (signal?.aborted) return { ok: false, error: SEND_ABORTED_ERROR };
    const sock = session.socket;
    if (!sock) return { ok: false, error: SOCKET_DISCONNECTED_ERROR };
    const jid = phoneToJid(phone);
    if (!jid) return { ok: false, error: INVALID_PHONE_ERROR };
    try {
      await sock.sendMessage(jid, { text: message });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };
}
