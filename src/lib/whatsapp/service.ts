/** PERINGATAN BAN-RISK (story 84, keputusan accepted-risk #11 R3): socket Baileys memakai koneksi non-resmi - nomor bisnis berisiko dibatasi/diban WhatsApp, terutama saat volume tiba-tiba (blast). Mitigasi wajib: kirim HANYA lewat outbox ini (claim atomik + pacing worker minIntervalMs), JANGAN tembak socket/API langsung; baca docs/whatsapp-rollout.md sebelum menaikkan laju kirim. */
/**
 * Service WhatsApp org-scoped: sesi status (machine state murni dipakai di
 * sini) + antrean outbox. Socket Baileys asli berjalan proses terpisah
 * (out of scope) — proses itu nanti membaca/menulis baris ini. Semua mutasi
 * org-guarded, transaction + advisory lock, audit.
 */
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  whatsappOutbox,
  whatsappSessions,
  type WhatsappOutboxRow,
  type WhatsappSession,
} from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { ValidationError } from "@/lib/safe-redirect-error";
import {
  InvalidWhatsappTransitionError,
  nextWhatsappStatus,
  type WhatsappStatus,
} from "./session-state";

export { InvalidWhatsappTransitionError };

/** Upaya kirim maksimum per baris outbox sebelum terminal `failed`. */
export const MAX_OUTBOX_ATTEMPTS = 5;
/** Batas karakter pesan WA per baris outbox (cegah payload raksasa). */
export const MAX_OUTBOX_MESSAGE_LENGTH = 4096;
/** Batas panjang kunci idempotensi per baris outbox. */
export const MAX_DEDUPE_KEY_LENGTH = 128;

/**
 * Umur lease klaim sebelum baris `sending` boleh direclaim worker lain
 * (cubic pr10 wa-service:340). 2x timeout sender: klaim sehat selalu
 * resolve jauh sebelum lease kedaluwarsa.
 */
export const CLAIM_LEASE_MS = 60_000;

/** Samarkan nomor untuk audit member-readable: +628******1234. */
export function maskPhone(phone: string): string {
  const p = phone.trim();
  if (p.length <= 4) return "****";
  const prefix = p.startsWith("+") ? "+" : "";
  return `${prefix}${"*".repeat(Math.max(p.length - prefix.length - 4, 1))}${p.slice(-4)}`;
}

/**
 * Samarkan nomor di dalam pesan error sender sebelum masuk audit
 * member-readable (error Baileys boleh menyebut nomor tujuan, mis.
 * "gagal kirim ke 62812..."). Digit-run >= 7 disamarkan, teks alasan
 * dipertahankan; lastError operasional tidak diubah.
 */
export function redactSenderError(error: string): string {
  return error.replace(/\+?[\d][\d\s().-]{5,}[\d]/g, (m) =>
    maskPhone(m.replace(/[\s().-]/g, "")),
  );
}

/** Sesi org, dibuat lazy (default disconnected). Dipakai actions (GET). */
export async function requireSession(orgId: string): Promise<WhatsappSession> {
  const [existing] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.orgId, orgId))
    .limit(1);
  if (existing) return existing;
  const [created] = await db
    .insert(whatsappSessions)
    .values({ orgId })
    .onConflictDoNothing({ target: whatsappSessions.orgId })
    .returning();
  if (created) return created;
  const [raced] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.orgId, orgId))
    .limit(1);
  if (!raced) throw new NotFoundError("Sesi WhatsApp tidak ditemukan.");
  return raced;
}

/**
 * Transisi status sesi org. Read-modify-write dalam satu tx dengan advisory
 * lock per org (family lock sama dengan accounting: menulis ke table yang
 * sama per-org, konsistensi cukup di level org). Optimistic: status dibaca
 * ulang DALAM tx, bukan dari luar — state machine murni menolak lompatan.
 */
export async function transitionWhatsappSession(
  userId: string,
  orgId: string,
  to: WhatsappStatus,
  extra?: { qrCode?: string | null; phone?: string | null },
): Promise<WhatsappSession> {
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
    );
    let [current] = await tx
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.orgId, orgId))
      .limit(1)
      .for("update");
    if (!current) {
      // L8: Buat dalam tx yang sama bila belum ada; jika race dengan
      // requireSession, baca ulang FOR UPDATE agar tidak melempar 404 palsu.
      const [created] = await tx
        .insert(whatsappSessions)
        .values({ orgId })
        .onConflictDoNothing({ target: whatsappSessions.orgId })
        .returning();
      if (created) {
        current = created;
      } else {
        const [raced] = await tx
          .select()
          .from(whatsappSessions)
          .where(eq(whatsappSessions.orgId, orgId))
          .limit(1)
          .for("update");
        if (!raced) throw new NotFoundError("Sesi WhatsApp tidak ditemukan.");
        current = raced;
      }
    }
    if (to !== "disconnected" && current.desiredStatus === "disconnected") {
      // H12: Admin explicitly disconnected this org's WA session — ignore
      // late/in-flight socket transitions until admin requests pairing again.
      return current;
    }
    const next = nextWhatsappStatus(current.status, to);
    const [updated] = await tx
      .update(whatsappSessions)
      .set({
        status: next,
        qrCode: next === "qr" ? (extra?.qrCode ?? current.qrCode) : null,
        phone:
          next === "connected"
            ? (extra?.phone ?? current.phone)
            : current.phone,
        updatedAt: new Date(),
      })
      .where(eq(whatsappSessions.id, current.id))
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "whatsapp.session.transition",
        entity: "whatsapp_session",
        entityId: updated.id,
        metadata: { from: current.status, to: next },
      },
      tx,
    );
    return updated;
  });
}

/**
 * Permintaan pairing QR atomik oleh Admin/Owner (H12): satu transaksi ber-lock
 * menyetel desiredStatus='connected' dan mentransisikan disconnected -> qr tanpa
 * TOCTOU race 409, sekaligus memberi sinyal worker Baileys untuk menyambung.
 */
export async function requestWhatsappPairing(
  userId: string,
  orgId: string,
): Promise<WhatsappSession> {
  await requireOrgRole(userId, orgId, "admin");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
    );
    let [current] = await tx
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.orgId, orgId))
      .limit(1)
      .for("update");
    if (!current) {
      const [created] = await tx
        .insert(whatsappSessions)
        .values({ orgId, desiredStatus: "connected" })
        .onConflictDoNothing({ target: whatsappSessions.orgId })
        .returning();
      if (created) {
        current = created;
      } else {
        const [raced] = await tx
          .select()
          .from(whatsappSessions)
          .where(eq(whatsappSessions.orgId, orgId))
          .limit(1)
          .for("update");
        if (!raced) throw new NotFoundError("Sesi WhatsApp tidak ditemukan.");
        current = raced;
      }
    }
    const nextStatus =
      current.status === "disconnected"
        ? nextWhatsappStatus(current.status, "qr")
        : current.status;
    const [updated] = await tx
      .update(whatsappSessions)
      .set({
        status: nextStatus,
        desiredStatus: "connected",
        qrCode: nextStatus === "qr" ? current.qrCode : null,
        updatedAt: new Date(),
      })
      .where(eq(whatsappSessions.id, current.id))
      .returning();
    if (
      nextStatus !== current.status ||
      current.desiredStatus !== "connected"
    ) {
      await recordAudit(
        {
          orgId,
          userId,
          action: "whatsapp.session.transition",
          entity: "whatsapp_session",
          entityId: updated.id,
          metadata: {
            from: current.status,
            to: nextStatus,
            desiredStatus: "connected",
          },
        },
        tx,
      );
    }
    return updated;
  });
}

/**
 * Putuskan sesi WA secara atomik oleh Admin/Owner (H12): menyetel
 * desiredStatus='disconnected' + status='disconnected' agar worker Baileys
 * segera menutup socket, menghentikan drain, dan tidak auto-reconnect.
 */
export async function disconnectWhatsappSession(
  userId: string,
  orgId: string,
): Promise<WhatsappSession> {
  await requireOrgRole(userId, orgId, "admin");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
    );
    let [current] = await tx
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.orgId, orgId))
      .limit(1)
      .for("update");
    if (!current) {
      const [created] = await tx
        .insert(whatsappSessions)
        .values({ orgId, desiredStatus: "disconnected" })
        .onConflictDoNothing({ target: whatsappSessions.orgId })
        .returning();
      if (created) {
        current = created;
      } else {
        const [raced] = await tx
          .select()
          .from(whatsappSessions)
          .where(eq(whatsappSessions.orgId, orgId))
          .limit(1)
          .for("update");
        if (!raced) throw new NotFoundError("Sesi WhatsApp tidak ditemukan.");
        current = raced;
      }
    }
    const nextStatus =
      current.status === "disconnected"
        ? "disconnected"
        : nextWhatsappStatus(current.status, "disconnected");
    const [updated] = await tx
      .update(whatsappSessions)
      .set({
        status: nextStatus,
        desiredStatus: "disconnected",
        qrCode: null,
        updatedAt: new Date(),
      })
      .where(eq(whatsappSessions.id, current.id))
      .returning();
    if (
      nextStatus !== current.status ||
      current.desiredStatus !== "disconnected"
    ) {
      await recordAudit(
        {
          orgId,
          userId,
          action: "whatsapp.session.transition",
          entity: "whatsapp_session",
          entityId: updated.id,
          metadata: {
            from: current.status,
            to: nextStatus,
            desiredStatus: "disconnected",
          },
        },
        tx,
      );
    }
    return updated;
  });
}

export const WORKER_HEARTBEAT_TTL_MS = 90_000;

export function isWorkerHeartbeatFresh(
  workerHeartbeatAt: Date | string | null | undefined,
): boolean {
  if (!workerHeartbeatAt) return false;
  return (
    Date.now() - new Date(workerHeartbeatAt).getTime() <=
    WORKER_HEARTBEAT_TTL_MS
  );
}

/**
 * Catat heartbeat worker dan baca keinginan status admin (`desiredStatus`)
 * untuk sinkronisasi kontrol antara Next.js API dan proses worker (H12 + L11).
 */
export async function recordWorkerHeartbeat(
  orgId: string,
): Promise<{ status: WhatsappStatus; desiredStatus: string }> {
  const now = new Date();
  const [updated] = await db
    .update(whatsappSessions)
    .set({ workerHeartbeatAt: now })
    .where(eq(whatsappSessions.orgId, orgId))
    .returning();
  if (updated) {
    return { status: updated.status, desiredStatus: updated.desiredStatus };
  }
  const created = await requireSession(orgId);
  await db
    .update(whatsappSessions)
    .set({ workerHeartbeatAt: now })
    .where(eq(whatsappSessions.id, created.id));
  return { status: created.status, desiredStatus: created.desiredStatus };
}

/**
 * Perbarui payload QR sesi yang SUDAH berstatus `qr`. Baileys memunculkan QR
 * baru tiap ~20 detik selama menunggu scan, dan `qr` ke `qr` bukan transisi
 * sah di mesin status, jadi ini bukan transisi dan tidak menulis audit.
 * Status bukan `qr` => tanpa perubahan: QR yang terlambat tidak menghidupkan
 * sesi yang sudah maju. System-level (dipanggil proses socket), orgId dari
 * sisi server. Kembalikan true bila ada baris yang diperbarui.
 */
export async function updateSessionQr(
  orgId: string,
  qrCode: string,
): Promise<boolean> {
  const updated = await db
    .update(whatsappSessions)
    .set({ qrCode, updatedAt: new Date() })
    .where(
      and(eq(whatsappSessions.orgId, orgId), eq(whatsappSessions.status, "qr")),
    )
    .returning();
  return updated.length > 0;
}

export interface EnqueueOutboxInput {
  phone: string;
  message: string;
  dedupeKey?: string;
}

function normalizeDedupeKey(raw?: string): string | null {
  if (raw === undefined) return null;
  const key = raw.trim();
  if (!key) return null;
  if (key.length > MAX_DEDUPE_KEY_LENGTH) {
    throw new ValidationError("Kunci dedupe maksimal 128 karakter.");
  }
  return key;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Lock the org queue (advisory lock), then read its session FOR UPDATE.
 * Every queue writer goes through here, so a concurrent disconnect
 * transition cannot commit between the `connected` check and the insert
 * (P1). The session is created lazily in the same tx.
 */
async function lockConnectedSession(tx: Tx, orgId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
  );
  let [session] = await tx
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.orgId, orgId))
    .limit(1)
    .for("update");
  if (!session) {
    // Lazy-create in the same tx; on a concurrent conflict, re-read (P2).
    const [created] = await tx
      .insert(whatsappSessions)
      .values({ orgId })
      .onConflictDoNothing({ target: whatsappSessions.orgId })
      .returning();
    if (created) {
      session = created;
    } else {
      const [raced] = await tx
        .select()
        .from(whatsappSessions)
        .where(eq(whatsappSessions.orgId, orgId))
        .limit(1);
      if (!raced) throw new NotFoundError("Sesi WhatsApp tidak ditemukan.");
      session = raced;
    }
  }
  if (session.status !== "connected") {
    throw new Error(
      "Sesi WhatsApp belum tersambung — hubungkan dulu sebelum mengirim.",
    );
  }
}

/** Antrekan kiriman WA; hanya saat sesi connected. */
export async function enqueueWhatsappMessage(
  userId: string,
  orgId: string,
  input: EnqueueOutboxInput,
): Promise<WhatsappOutboxRow> {
  await requireOrgRole(userId, orgId, "member");
  if (!input.phone.trim() || !input.message.trim()) {
    throw new Error("Nomor dan isi pesan wajib diisi.");
  }
  if (input.message.length > MAX_OUTBOX_MESSAGE_LENGTH) {
    throw new ValidationError("Pesan WhatsApp maksimal 4096 karakter.");
  }
  const dedupeKey = normalizeDedupeKey(input.dedupeKey);
  return db.transaction(async (tx) => {
    await lockConnectedSession(tx, orgId);
    const values = {
      orgId,
      phone: input.phone.trim(),
      message: input.message,
      ...(dedupeKey !== null ? { dedupeKey } : {}),
      status: "queued" as const,
      // Same post-lock clock as enqueueWhatsappBatch: the column default
      // now() is the transaction start time, taken before the lock.
      createdAt: sql`clock_timestamp()`,
    };
    let row: WhatsappOutboxRow | undefined;
    if (dedupeKey !== null) {
      [row] = await tx
        .insert(whatsappOutbox)
        .values(values)
        .onConflictDoNothing({
          target: [whatsappOutbox.orgId, whatsappOutbox.dedupeKey],
          where: sql`dedupe_key IS NOT NULL`,
        })
        .returning();
      if (!row) {
        const [existing] = await tx
          .select()
          .from(whatsappOutbox)
          .where(
            and(
              eq(whatsappOutbox.orgId, orgId),
              eq(whatsappOutbox.dedupeKey, dedupeKey),
            ),
          )
          .limit(1);
        if (!existing) throw new NotFoundError("Baris outbox tidak ditemukan.");
        // L10: Terminally failed deduped rows must allow retry instead of
        // silently dead-ending future dispatches with `{ enqueued: true }`.
        if (
          existing.status === "failed" &&
          existing.attempts >= MAX_OUTBOX_ATTEMPTS
        ) {
          const [requeued] = await tx
            .update(whatsappOutbox)
            .set({
              phone: input.phone.trim(),
              message: input.message,
              status: "queued",
              attempts: 0,
              lastError: null,
              claimedAt: null,
              claimToken: null,
              createdAt: sql`clock_timestamp()`,
            })
            .where(eq(whatsappOutbox.id, existing.id))
            .returning();
          row = requeued;
        } else {
          return existing;
        }
      }
    } else {
      [row] = await tx.insert(whatsappOutbox).values(values).returning();
    }
    await recordAudit(
      {
        orgId,
        userId,
        action: "whatsapp.outbox.enqueue",
        entity: "whatsapp_outbox",
        entityId: row.id,
        metadata: { phone: maskPhone(input.phone) },
      },
      tx,
    );
    return row;
  });
}

/** Audit for one batch: one audit row for the whole batch. */
export interface WhatsappBatchAudit {
  action: string;
  metadata: Record<string, unknown>;
}

/**
 * Enqueue many messages at once in ONE transaction (blast): one advisory
 * lock, one session check, one multi-row INSERT, one audit row. All rows
 * go in or none at all: a failure at any step (invalid item, session not
 * yet connected, audit failed) leaves no half-built queue.
 *
 * FIFO: each row's `createdAt` goes up by 1 microsecond following the order
 * of `items`, computed from the DB clock like the single-row path. The
 * worker drains ORDER BY created_at, so the batch is sent in list order and
 * other entries that came in before or after it stay in position. The
 * result rows follow the order of `items`.
 *
 * The clock is read with clock_timestamp() at INSERT time, after the queue
 * lock, on this path and on the single-row path. now() returns the
 * transaction start time, which is taken before the lock, so two enqueues
 * contending for one org could sort opposite to the order the lock
 * serialized them in.
 */
export async function enqueueWhatsappBatch(
  userId: string,
  orgId: string,
  items: readonly EnqueueOutboxInput[],
  audit: WhatsappBatchAudit,
): Promise<WhatsappOutboxRow[]> {
  await requireOrgRole(userId, orgId, "member");
  if (items.length === 0) throw new Error("Daftar kiriman batch kosong.");
  const normalized = items.map(({ phone, message, dedupeKey }, idx) => {
    if (!phone.trim() || !message.trim()) {
      throw new Error(
        `Nomor dan isi pesan wajib diisi (kiriman ke-${idx + 1}).`,
      );
    }
    if (message.length > MAX_OUTBOX_MESSAGE_LENGTH) {
      throw new ValidationError("Pesan WhatsApp maksimal 4096 karakter.");
    }
    return {
      phone: phone.trim(),
      message,
      dedupeKey: normalizeDedupeKey(dedupeKey),
    };
  });
  const hasDedupe = normalized.some((item) => item.dedupeKey !== null);
  return db.transaction(async (tx) => {
    await lockConnectedSession(tx, orgId);
    if (!hasDedupe) {
      const rows = await tx
        .insert(whatsappOutbox)
        .values(
          normalized.map(({ phone, message }, idx) => ({
            orgId,
            phone,
            message,
            status: "queued" as const,
            // Offset per row pins the list order: the raw clock reading is not
            // guaranteed to rise from one row to the next.
            createdAt: sql`clock_timestamp() + ${idx} * interval '1 microsecond'`,
          })),
        )
        .returning();
      await recordAudit(
        {
          orgId,
          userId,
          action: audit.action,
          entity: "whatsapp_outbox",
          entityId: null,
          metadata: audit.metadata,
        },
        tx,
      );
      return rows;
    }

    const seenKeys = new Set<string>();
    const toInsert = normalized.filter((item) => {
      if (item.dedupeKey === null) return true;
      if (seenKeys.has(item.dedupeKey)) return false;
      seenKeys.add(item.dedupeKey);
      return true;
    });
    const inserted = await tx
      .insert(whatsappOutbox)
      .values(
        toInsert.map(({ phone, message, dedupeKey }, idx) => ({
          orgId,
          phone,
          message,
          dedupeKey,
          status: "queued" as const,
          createdAt: sql`clock_timestamp() + ${idx} * interval '1 microsecond'`,
        })),
      )
      .onConflictDoNothing({
        target: [whatsappOutbox.orgId, whatsappOutbox.dedupeKey],
        where: sql`dedupe_key IS NOT NULL`,
      })
      .returning();

    const byKey = new Map<string, WhatsappOutboxRow>();
    for (const r of inserted) {
      if (r.dedupeKey) byKey.set(r.dedupeKey, r);
    }
    const missingKeys = [...seenKeys].filter((k) => !byKey.has(k));
    if (missingKeys.length > 0) {
      const normalizedByKey = new Map<string, (typeof normalized)[number]>();
      for (const n of normalized) {
        if (n.dedupeKey !== null && !normalizedByKey.has(n.dedupeKey)) {
          normalizedByKey.set(n.dedupeKey, n);
        }
      }
      const existing = await tx
        .select()
        .from(whatsappOutbox)
        .where(
          and(
            eq(whatsappOutbox.orgId, orgId),
            inArray(whatsappOutbox.dedupeKey, missingKeys),
          ),
        );
      for (const r of existing) {
        if (!r.dedupeKey) continue;
        // L10: Allow retrying terminally failed deduped entries in batch mode too.
        if (r.status === "failed" && r.attempts >= MAX_OUTBOX_ATTEMPTS) {
          const item = normalizedByKey.get(r.dedupeKey);
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- pembaruan baris gagal terminal di satu transaksi DB yang sama: berurutan by design
          const [requeued] = await tx
            .update(whatsappOutbox)
            .set({
              phone: item?.phone ?? r.phone,
              message: item?.message ?? r.message,
              status: "queued",
              attempts: 0,
              lastError: null,
              claimedAt: null,
              claimToken: null,
              createdAt: sql`clock_timestamp()`,
            })
            .where(eq(whatsappOutbox.id, r.id))
            .returning();
          if (requeued) {
            byKey.set(r.dedupeKey, requeued);
            inserted.push(requeued);
            continue;
          }
        }
        byKey.set(r.dedupeKey, r);
      }
    }

    if (inserted.length > 0) {
      await recordAudit(
        {
          orgId,
          userId,
          action: audit.action,
          entity: "whatsapp_outbox",
          entityId: null,
          metadata: audit.metadata,
        },
        tx,
      );
    }

    let nonDedupeCursor = 0;
    const nonDedupeInserted = inserted.filter((r) => r.dedupeKey === null);
    return normalized
      .map((item) => {
        if (item.dedupeKey !== null) {
          return byKey.get(item.dedupeKey);
        }
        return nonDedupeInserted[nonDedupeCursor++];
      })
      .filter((r): r is WhatsappOutboxRow => r !== undefined);
  });
}

/**
 * Baris siap-kirim milik org, urut dibuat (FIFO) — dibaca worker. Termasuk
 * `failed` yang attempts-nya belum habis (retry otomatis tiap drain);
 * `failed` yang attempts >= MAX_OUTBOX_ATTEMPTS hanya hidup via requeue.
 */
export async function listQueuedOutbox(
  orgId: string,
  limit = 50,
): Promise<WhatsappOutboxRow[]> {
  return db
    .select()
    .from(whatsappOutbox)
    .where(
      and(
        eq(whatsappOutbox.orgId, orgId),
        // H11: Enforce MAX_OUTBOX_ATTEMPTS on BOTH `queued` and `failed` rows.
        lt(whatsappOutbox.attempts, MAX_OUTBOX_ATTEMPTS),
        or(
          eq(whatsappOutbox.status, "queued"),
          eq(whatsappOutbox.status, "failed"),
        ),
      ),
    )
    .orderBy(asc(whatsappOutbox.createdAt))
    .limit(limit);
}

/**
 * Klaim atomik sebelum send (hardening worker): UPDATE ... WHERE status =
 * 'queued' di dalam advisory lock per-org, jadi dua worker (atau crash
 * sebelum resolve) tidak pernah mengirim pesan yang sama dua kali. Baris
 * yang gagal diklaim (sudah diambil worker lain) dilewati. Retry: baris
 * `failed` yang attempts-nya < MAX_OUTBOX_ATTEMPTS ikut bisa diklaim.
 * attempts dihitung saat KLAIM (bukan resolve): crash sebelum resolve
 * tetap menghabiskan jatah, jadi poison guard reclaim bisa trip
 * (cubic pr10 wa-service:352). claimed_at menandai awal lease; claimToken
 * memagari resolveOutbox/releaseClaimedOutbox (M21).
 */
export async function claimOutbox(
  orgId: string,
  rowId: string,
  claimToken?: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
    );
    const updated = await tx
      .update(whatsappOutbox)
      .set({
        status: "sending",
        attempts: sql`${whatsappOutbox.attempts} + 1`,
        claimedAt: new Date(),
        claimToken: claimToken ?? null,
      })
      .where(
        and(
          eq(whatsappOutbox.id, rowId),
          eq(whatsappOutbox.orgId, orgId),
          // H11: Never re-claim rows that already exhausted MAX_OUTBOX_ATTEMPTS.
          lt(whatsappOutbox.attempts, MAX_OUTBOX_ATTEMPTS),
          or(
            eq(whatsappOutbox.status, "queued"),
            eq(whatsappOutbox.status, "failed"),
          ),
        ),
      )
      .returning();
    return updated.length > 0;
  });
}

export interface OutboxResult {
  id: string;
  ok: boolean;
  error?: string;
}

/**
 * Requeue manual oleh operator: `failed` -> `queued` + attempts direset.
 * Tanpa ini pesan gagal harus diketik ulang dari nol.
 */
export async function requeueOutbox(
  userId: string,
  orgId: string,
  rowId: string,
): Promise<WhatsappOutboxRow> {
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
    );
    const [row] = await tx
      .select()
      .from(whatsappOutbox)
      .where(and(eq(whatsappOutbox.id, rowId), eq(whatsappOutbox.orgId, orgId)))
      .limit(1)
      .for("update");
    if (!row) throw new NotFoundError("Pesan tidak ditemukan.");
    if (row.status !== "failed") {
      throw new Error("Hanya pesan gagal yang bisa diantrekan ulang.");
    }
    const [updated] = await tx
      .update(whatsappOutbox)
      .set({
        status: "queued",
        attempts: 0,
        lastError: null,
        claimedAt: null,
        claimToken: null,
      })
      .where(eq(whatsappOutbox.id, row.id))
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "whatsapp.outbox.requeue",
        entity: "whatsapp_outbox",
        entityId: row.id,
        metadata: {},
      },
      tx,
    );
    return updated;
  });
}

/**
 * Pemulihan crash: baris `sending` yang pemiliknya mati (kill -9 antara
 * claim dan resolve) tidak pernah dibaca listQueued — kembalikan ke
 * `queued` agar terkirim ulang. Baris yang attempts-nya sudah habis
 * langsung `failed` (racun tidak boleh diulang selamanya). Hanya baris
 * yang lease-nya kedaluwarsa (atau pra-lease, claimed_at NULL) yang
 * diambil — kiriman aktif worker lain tidak boleh dicuri (cubic pr10
 * wa-service:340). Dipanggil sekali saat worker start. Kembalikan jumlah
 * baris dipulihkan.
 */
export async function reclaimStuckOutbox(
  orgId: string,
  opts: { leaseMs?: number } = {},
): Promise<number> {
  const leaseMs = opts.leaseMs ?? CLAIM_LEASE_MS;
  const cutoff = new Date(Date.now() - leaseMs);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
    );
    const stuck = await tx
      .select()
      .from(whatsappOutbox)
      .where(
        and(
          eq(whatsappOutbox.orgId, orgId),
          eq(whatsappOutbox.status, "sending"),
          or(
            isNull(whatsappOutbox.claimedAt),
            lt(whatsappOutbox.claimedAt, cutoff),
          ),
        ),
      );
    for (const row of stuck) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- pembaruan antrean di satu transaksi, di balik advisory lock per org
      await tx
        .update(whatsappOutbox)
        .set(
          row.attempts >= MAX_OUTBOX_ATTEMPTS
            ? {
                status: "failed",
                lastError: "Worker mati saat mengirim; batas percobaan habis.",
                claimedAt: null,
                claimToken: null,
              }
            : { status: "queued", claimedAt: null, claimToken: null },
        )
        .where(eq(whatsappOutbox.id, row.id));
    }
    return stuck.length;
  });
}

/**
 * Lepaskan klaim yang resolve-nya gagal (DB blip setelah send): bila jatah
 * attempts belum habis, kembali ke `queued`; bila sudah habis (>= MAX), tandai
 * terminal `failed` agar tidak memicu loop spam tanpa batas (H11). Tidak
 * menggandakan hitungan attempts (sudah dinaikkan saat claimOutbox). Dipagari
 * `claimToken` bila disediakan (M21).
 */
export async function releaseClaimedOutbox(
  orgId: string,
  rowId: string,
  claimToken?: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
    );
    const [row] = await tx
      .select()
      .from(whatsappOutbox)
      .where(
        and(
          eq(whatsappOutbox.id, rowId),
          eq(whatsappOutbox.orgId, orgId),
          eq(whatsappOutbox.status, "sending"),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) return false;
    if (
      (claimToken !== undefined && row.claimToken !== claimToken) ||
      (claimToken === undefined && row.claimToken !== null)
    ) {
      return false;
    }
    const exhausted = row.attempts >= MAX_OUTBOX_ATTEMPTS;
    const updated = await tx
      .update(whatsappOutbox)
      .set(
        exhausted
          ? {
              status: "failed",
              lastError:
                "Gagal memperbarui status pengiriman; batas percobaan habis.",
              claimedAt: null,
              claimToken: null,
            }
          : {
              status: "queued",
              claimedAt: null,
              claimToken: null,
            },
      )
      .where(eq(whatsappOutbox.id, row.id))
      .returning();
    return updated.length > 0;
  });
}

/**
 * Tandai hasil kirim worker (sent / failed + pesan error). Idempoten per
 * baris: sudah sent/failed => tanpa perubahan (transisi terminal per
 * resolve). attempts TIDAK dihitung di sini — klaim yang menghitung
 * (cubic pr10 wa-service:352). Dipagari `claimToken` (M21) agar worker basi
 * setelah CLAIM_LEASE_MS tidak menimpa klaim aktif worker lain.
 */
export async function resolveOutbox(
  userId: string,
  orgId: string,
  result: OutboxResult,
  opts?: { claimToken?: string },
): Promise<WhatsappOutboxRow | null> {
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
    );
    const [row] = await tx
      .select()
      .from(whatsappOutbox)
      .where(
        and(eq(whatsappOutbox.id, result.id), eq(whatsappOutbox.orgId, orgId)),
      )
      .limit(1)
      .for("update");
    if (!row) return null;
    if (row.status === "sent" || row.status === "failed") return row;
    // M21: Fencing check — if claimed with a token, only the active claim
    // holder may resolve it. A stale worker past CLAIM_LEASE_MS sees a
    // mismatched token (or non-sending status) and cannot overwrite.
    if (opts?.claimToken !== undefined) {
      if (row.status !== "sending" || row.claimToken !== opts.claimToken) {
        return null;
      }
    } else if (row.claimToken !== null) {
      return null;
    }
    const [updated] = await tx
      .update(whatsappOutbox)
      .set({
        status: result.ok ? "sent" : "failed",
        lastError: result.ok ? null : (result.error ?? "Gagal mengirim."),
        sentAt: result.ok ? new Date() : null,
        claimedAt: null,
        claimToken: null,
      })
      .where(eq(whatsappOutbox.id, row.id))
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "whatsapp.outbox.resolve",
        entity: "whatsapp_outbox",
        entityId: row.id,
        metadata: {
          ok: result.ok,
          error: result.error ? redactSenderError(result.error) : null,
        },
      },
      tx,
    );
    return updated;
  });
}
