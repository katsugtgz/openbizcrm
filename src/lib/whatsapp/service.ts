/** PERINGATAN BAN-RISK (story 84, keputusan accepted-risk #11 R3): socket Baileys memakai koneksi non-resmi - nomor bisnis berisiko dibatasi/diban WhatsApp, terutama saat volume tiba-tiba (blast). Mitigasi wajib: kirim HANYA lewat outbox ini (claim atomik + pacing worker minIntervalMs), JANGAN tembak socket/API langsung; baca docs/whatsapp-rollout.md sebelum menaikkan laju kirim. */
/**
 * Service WhatsApp org-scoped: mesin status sesi + antrean outbox + utilitas
 * telepon kanonik. Socket Baileys berjalan proses terpisah — semua mutasi
 * org-guarded, transaction + advisory lock `wa:{orgId}`, audit.
 */
import { and, asc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  whatsappOutbox,
  whatsappSessions,
  type WhatsappOutboxRow,
  type WhatsappSession,
} from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";

export type WhatsappStatus = "disconnected" | "qr" | "connecting" | "connected";

export class InvalidWhatsappTransitionError extends Error {
  constructor(from: WhatsappStatus, to: WhatsappStatus) {
    super(
      `Transisi WhatsApp tidak valid: ${from} -> ${to}. ` +
        "Path yang sah: disconnected -> qr -> connecting -> connected, " +
        "disconnected -> connected (creds tersimpan), qr -> qr (refresh QR), " +
        "serta disconnected dari status mana pun.",
    );
    this.name = "InvalidWhatsappTransitionError";
  }
}

/** from -> daftar status tujuan yang sah (deklaratif; sumber kebenaran). */
export const WHATSAPP_TRANSITIONS = new Map<WhatsappStatus, WhatsappStatus[]>([
  ["disconnected", ["qr", "connected", "disconnected"]],
  ["qr", ["qr", "connecting", "disconnected"]],
  ["connecting", ["connected", "disconnected"]],
  ["connected", ["disconnected"]],
]);

export function canTransition(
  from: WhatsappStatus,
  to: WhatsappStatus,
): boolean {
  return (WHATSAPP_TRANSITIONS.get(from) ?? []).includes(to);
}

export function nextWhatsappStatus(
  from: WhatsappStatus,
  to: WhatsappStatus,
): WhatsappStatus {
  if (!canTransition(from, to)) {
    throw new InvalidWhatsappTransitionError(from, to);
  }
  return to;
}

/** Upaya kirim maksimum per baris outbox sebelum terminal `failed`. */
export const MAX_OUTBOX_ATTEMPTS = 5;

/**
 * Umur lease klaim sebelum baris `sending` boleh direclaim worker lain
 * (cubic pr10 wa-service:340). 2x timeout sender: klaim sehat selalu
 * resolve jauh sebelum lease kedaluwarsa.
 */
export const CLAIM_LEASE_MS = 60_000;

function normalizedPhoneDigits(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  return digits;
}

/**
 * Normalisasi nomor Indonesia: buang spasi/tanda, `0...` -> `62...`,
 * pertahankan `+` bila ada. Kembalikan "" bila tidak ada digit.
 */
export function normalizePhone(raw: string): string {
  const trimmed = raw.trim();
  const digits = normalizedPhoneDigits(trimmed);
  if (!digits) return "";
  return `${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}

/** Valid: 7-16 digit (setelah normalisasi, tanpa `+`). */
export function isValidPhone(raw: string): boolean {
  const digits = normalizedPhoneDigits(raw);
  return digits.length >= 7 && digits.length <= 16;
}

/**
 * Normalkan nomor lokal ke JID pengguna: `08...`, `+628...`, `628...` menjadi
 * `628...@s.whatsapp.net`. Null bila bukan 7-16 digit.
 */
export function phoneToJid(phone: string): string | null {
  const digits = normalizedPhoneDigits(phone);
  return digits.length >= 7 && digits.length <= 16
    ? `${digits}@s.whatsapp.net`
    : null;
}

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

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type SessionExec = Tx | typeof db;

async function lockOrgQueue(tx: Tx, orgId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`wa:${orgId}`}))`,
  );
}

async function findOrCreateSession(
  exec: SessionExec,
  orgId: string,
  lockForUpdate = false,
): Promise<WhatsappSession> {
  const selectSession = () => {
    const query = exec
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.orgId, orgId))
      .limit(1);
    return lockForUpdate ? query.for("update") : query;
  };
  const [existing] = await selectSession();
  if (existing) return existing;
  const [created] = await exec
    .insert(whatsappSessions)
    .values({ orgId })
    .onConflictDoNothing({ target: whatsappSessions.orgId })
    .returning();
  if (created) return created;
  const [raced] = await selectSession();
  if (!raced) throw new NotFoundError("Sesi WhatsApp tidak ditemukan.");
  return raced;
}

/** Sesi org, dibuat lazy (default disconnected). Dipakai actions (GET). */
export async function requireSession(orgId: string): Promise<WhatsappSession> {
  return findOrCreateSession(db, orgId);
}

/**
 * Transisi status sesi org. Read-modify-write dalam satu tx dengan advisory
 * lock per org. Transisi diri (mis. refresh payload QR `qr -> qr`)
 * memperbarui baris tanpa menulis audit perubahan status duplikat.
 */
export async function transitionWhatsappSession(
  userId: string,
  orgId: string,
  to: WhatsappStatus,
  extra?: { qrCode?: string | null; phone?: string | null },
): Promise<WhatsappSession> {
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    await lockOrgQueue(tx, orgId);
    const current = await findOrCreateSession(tx, orgId, true);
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
    if (current.status !== next) {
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
    }
    return updated;
  });
}

export interface EnqueueOutboxInput {
  phone: string;
  message: string;
}

/**
 * Lock the org queue (advisory lock), then read its session FOR UPDATE.
 * Every queue writer goes through here, so a concurrent disconnect
 * transition cannot commit between the `connected` check and the insert
 * (P1). The session is created lazily in the same tx.
 */
async function lockConnectedSession(tx: Tx, orgId: string): Promise<void> {
  await lockOrgQueue(tx, orgId);
  const session = await findOrCreateSession(tx, orgId, true);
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
  return db.transaction(async (tx) => {
    await lockConnectedSession(tx, orgId);
    const [row] = await tx
      .insert(whatsappOutbox)
      .values({
        orgId,
        phone: input.phone.trim(),
        message: input.message,
        status: "queued",
        // Same post-lock clock as enqueueWhatsappBatch: the column default
        // now() is the transaction start time, taken before the lock.
        createdAt: sql`clock_timestamp()`,
      })
      .returning();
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
 * Enqueue many messages at once in ONE transaction (blast / HR batch): one
 * advisory lock, one session check, one multi-row INSERT, one audit row.
 * All rows go in or none at all: a failure at any step (invalid item,
 * session not yet connected, audit failed) leaves no half-built queue.
 *
 * FIFO: each row's `createdAt` goes up by 1 microsecond following the order
 * of `items`, computed from the DB clock like the single-row path.
 */
export async function enqueueWhatsappBatch(
  userId: string,
  orgId: string,
  items: readonly EnqueueOutboxInput[],
  audit: WhatsappBatchAudit,
): Promise<WhatsappOutboxRow[]> {
  await requireOrgRole(userId, orgId, "member");
  if (items.length === 0) throw new Error("Daftar kiriman batch kosong.");
  items.forEach(({ phone, message }, idx) => {
    if (!phone.trim() || !message.trim()) {
      throw new Error(
        `Nomor dan isi pesan wajib diisi (kiriman ke-${idx + 1}).`,
      );
    }
  });
  return db.transaction(async (tx) => {
    await lockConnectedSession(tx, orgId);
    const rows = await tx
      .insert(whatsappOutbox)
      .values(
        items.map(({ phone, message }, idx) => ({
          orgId,
          phone: phone.trim(),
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
        or(
          eq(whatsappOutbox.status, "queued"),
          and(
            eq(whatsappOutbox.status, "failed"),
            lt(whatsappOutbox.attempts, MAX_OUTBOX_ATTEMPTS),
          ),
        ),
      ),
    )
    .orderBy(asc(whatsappOutbox.createdAt))
    .limit(limit);
}

/**
 * Klaim atomik sebelum send (hardening worker): UPDATE ... WHERE status =
 * 'queued' di dalam advisory lock per-org, jadi dua worker (atau crash
 * sebelum resolve) tidak pernah mengirim pesan yang sama dua kali.
 */
export async function claimOutbox(
  orgId: string,
  rowId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockOrgQueue(tx, orgId);
    const updated = await tx
      .update(whatsappOutbox)
      .set({
        status: "sending",
        attempts: sql`${whatsappOutbox.attempts} + 1`,
        claimedAt: new Date(),
      })
      .where(
        and(
          eq(whatsappOutbox.id, rowId),
          eq(whatsappOutbox.orgId, orgId),
          or(
            eq(whatsappOutbox.status, "queued"),
            and(
              eq(whatsappOutbox.status, "failed"),
              lt(whatsappOutbox.attempts, MAX_OUTBOX_ATTEMPTS),
            ),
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
    await lockOrgQueue(tx, orgId);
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
      .set({ status: "queued", attempts: 0, lastError: null })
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
 * claim dan resolve) dikembalikan ke `queued` (atau terminal `failed` bila
 * jatah percobaan habis). Hanya baris yang lease-nya kedaluwarsa.
 */
export async function reclaimStuckOutbox(
  orgId: string,
  opts: { leaseMs?: number } = {},
): Promise<number> {
  const leaseMs = opts.leaseMs ?? CLAIM_LEASE_MS;
  const cutoff = new Date(Date.now() - leaseMs);
  return db.transaction(async (tx) => {
    await lockOrgQueue(tx, orgId);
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
              }
            : { status: "queued" },
        )
        .where(eq(whatsappOutbox.id, row.id));
    }
    return stuck.length;
  });
}

/**
 * Lepaskan klaim yang resolve-nya gagal (DB blip setelah send): baris
 * `sending` kembali `queued` + attempts dihitung, jadi drain berikut
 * mencoba lagi alih-alih baris yatim selamanya.
 */
export async function releaseClaimedOutbox(
  orgId: string,
  rowId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockOrgQueue(tx, orgId);
    const updated = await tx
      .update(whatsappOutbox)
      .set({
        status: "queued",
        attempts: sql`${whatsappOutbox.attempts} + 1`,
        claimedAt: null,
      })
      .where(
        and(
          eq(whatsappOutbox.id, rowId),
          eq(whatsappOutbox.orgId, orgId),
          eq(whatsappOutbox.status, "sending"),
        ),
      )
      .returning();
    return updated.length > 0;
  });
}

/**
 * Tandai hasil kirim worker (sent / failed + pesan error). Idempoten per
 * baris: sudah sent/failed => tanpa perubahan.
 */
export async function resolveOutbox(
  userId: string,
  orgId: string,
  result: OutboxResult,
): Promise<WhatsappOutboxRow | null> {
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    await lockOrgQueue(tx, orgId);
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
    const [updated] = await tx
      .update(whatsappOutbox)
      .set({
        status: result.ok ? "sent" : "failed",
        lastError: result.ok ? null : (result.error ?? "Gagal mengirim."),
        sentAt: result.ok ? new Date() : null,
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
