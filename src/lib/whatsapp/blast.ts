/**
 * WhatsApp blast to a contact list (story 83): CRM contact source, recipient
 * cap, audit with masked numbers.
 *
 * Rate limit policy (2 layers, honest about its limits):
 * 1. sendBlast enqueues FIFO to the same outbox in one atomic transaction
 *    (cap BLAST_MAX_RECIPIENTS per call) — fast, no sleep.
 * 2. The send rate is enforced in the WORKER drain (drainOutbox opts
 *    minIntervalMs/maxMessagesPerDrain, ./worker.ts) — use
 *    blastIntervalMs(BLAST_DEFAULT_RATE_PER_MINUTE) so a blast does not fire
 *    hundreds of messages at once (a ban trigger — see the warning in
 *    ./service.ts). Duration estimate: planBlast().
 *
 * Role: admin (bulk send + reading contact PII).
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireOrgRole } from "@/lib/org-scope";
import { enqueueWhatsappBatch, maskPhone } from "./service";

/** Batas penerima per panggilan sendBlast. */
export const BLAST_MAX_RECIPIENTS = 500;
/** Laju anjuran blast: 20 pesan/menit (interval 3 detik). */
export const BLAST_DEFAULT_RATE_PER_MINUTE = 20;
/** Batas baca kontak per panggilan (sama dengan cap kirim). */
export const BLAST_CONTACT_LIMIT = 500;
/** Sampel nomor samar di audit (ruang metadata terbatas). */
export const BLAST_AUDIT_PHONE_SAMPLE = 10;

/** Interval antar-kirim (ms) dari laju per menit — MURNI. */
export function blastIntervalMs(ratePerMinute: number): number {
  if (!Number.isFinite(ratePerMinute) || ratePerMinute <= 0) {
    throw new Error("Laju kirim harus > 0 pesan/menit.");
  }
  return Math.floor(60_000 / ratePerMinute);
}

/** Rencana blast: interval + estimasi durasi total — MURNI. */
export function planBlast(
  recipientCount: number,
  ratePerMinute: number = BLAST_DEFAULT_RATE_PER_MINUTE,
): { intervalMs: number; estimatedTotalMs: number } {
  if (!Number.isInteger(recipientCount) || recipientCount < 0) {
    throw new Error("Jumlah penerima harus bilangan bulat >= 0.");
  }
  const intervalMs = blastIntervalMs(ratePerMinute);
  return {
    intervalMs,
    estimatedTotalMs: Math.max(recipientCount - 1, 0) * intervalMs,
  };
}

/** Potong array jadi chunk ukuran n — MURNI (untuk batch UI/progress). */
export function chunkArray<T>(items: T[], size: number): T[][] {
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error("Ukuran chunk harus bilangan bulat > 0.");
  }
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Sampel nomor samar untuk metadata audit — MURNI. Jangan pernah menaruh
 * nomor mentah di audit member-readable.
 */
export function maskedPhoneSample(
  phones: string[],
  limit: number = BLAST_AUDIT_PHONE_SAMPLE,
): string[] {
  return phones.slice(0, Math.max(limit, 0)).map(maskPhone);
}

export interface BlastContact {
  id: string;
  name: string;
  phone: string;
}

/**
 * Daftar kontak blast: crm_contacts org yang punya nomor (filter opsional
 * per perusahaan CRM). Urut nama agar urutan antre deterministik.
 */
export async function listBlastContacts(
  userId: string,
  orgId: string,
  opts: { companyId?: string; limit?: number } = {},
): Promise<BlastContact[]> {
  await requireOrgRole(userId, orgId, "admin");
  const limit = Math.min(Math.max(opts.limit ?? BLAST_CONTACT_LIMIT, 1), 2000);
  const rows = await db
    .select({
      id: schema.crmContacts.id,
      name: schema.crmContacts.name,
      phone: schema.crmContacts.phone,
    })
    .from(schema.crmContacts)
    .where(
      and(
        eq(schema.crmContacts.orgId, orgId),
        isNotNull(schema.crmContacts.phone),
        ...(opts.companyId
          ? [eq(schema.crmContacts.companyId, opts.companyId)]
          : []),
      ),
    )
    .orderBy(schema.crmContacts.name)
    .limit(limit);
  // phone NOT NULL di query tapi bisa string kosong — saring di sini.
  return rows
    .filter((r) => r.phone && r.phone.trim().length > 0)
    .map((r) => ({ id: r.id, name: r.name, phone: r.phone!.trim() }));
}

export interface BlastResult {
  enqueuedIds: string[];
  count: number;
  ratePerMinute: number;
  intervalMs: number;
}

/**
 * Send blast: enqueue the same `message` to all recipients through the
 * outbox in ONE transaction (enqueueWhatsappBatch): connected check,
 * multi-row INSERT, and blast audit. All recipients are enqueued or none
 * at all; a session that is not connected yet throws before anything is
 * enqueued. The brief `whatsapp.blast.send` audit includes a sample of
 * masked numbers.
 *
 * Recipients arrive ALREADY resolved (see listBlastContacts), so this
 * function is pure enqueue + audit orchestration and easy to test.
 */
export async function sendBlast(
  userId: string,
  orgId: string,
  input: {
    recipients: { phone: string; name?: string }[];
    message: string;
    ratePerMinute?: number;
  },
): Promise<BlastResult> {
  await requireOrgRole(userId, orgId, "admin");
  const message = input.message.trim();
  if (!message) throw new Error("Isi pesan blast wajib diisi.");
  if (input.recipients.length === 0) {
    throw new Error("Daftar penerima blast kosong.");
  }
  if (input.recipients.length > BLAST_MAX_RECIPIENTS) {
    throw new Error(
      `Maksimal ${BLAST_MAX_RECIPIENTS} penerima per blast — bagi jadi beberapa blast.`,
    );
  }
  const ratePerMinute = input.ratePerMinute ?? BLAST_DEFAULT_RATE_PER_MINUTE;
  const { intervalMs } = planBlast(input.recipients.length, ratePerMinute);
  const rows = await enqueueWhatsappBatch(
    userId,
    orgId,
    input.recipients.map((r) => ({ phone: r.phone, message })),
    {
      action: "whatsapp.blast.send",
      metadata: {
        count: input.recipients.length,
        ratePerMinute,
        intervalMs,
        phones: maskedPhoneSample(input.recipients.map((r) => r.phone)),
      },
    },
  );
  const enqueuedIds = rows.map((r) => r.id);
  return { enqueuedIds, count: enqueuedIds.length, ratePerMinute, intervalMs };
}
