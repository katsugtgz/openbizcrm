/**
 * Blast WhatsApp ke daftar kontak (story 83): sumber kontak CRM, cap
 * penerima, audit bernomor samar.
 *
 * Kebijakan rate limit (2 lapis, jujur soal batasnya):
 * 1. sendBlast mengantre FIFO ke outbox yang sama (cap BLAST_MAX_RECIPIENTS
 *    per panggilan) — cepat, tanpa sleep.
 * 2. Penegakan laju kirim ada di WORKER drain (drainOutbox opts
 *    minIntervalMs/maxMessagesPerDrain, ./worker.ts) — gunakan
 *    blastIntervalMs(BLAST_DEFAULT_RATE_PER_MINUTE) agar blast tidak
 *    menembak ratusan pesan sekaligus (pemicu ban — lihat peringatan di
 *    ./service.ts). Estimasi durasi: planBlast().
 *
 * Peran: admin (kirim massal + baca PII kontak).
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { enqueueWhatsappMessage, maskPhone } from "./service";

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
 * Kirim blast: antrekan `message` yang sama ke semua penerima via outbox
 * (FIFO, idempotent resolve, cek connected dari enqueue — panggilan
 * pertama melempar bila sesi belum connected sebelum ada yang antre).
 * Audit ringkas `whatsapp.blast.send` dicatat dengan sampel nomor samar.
 *
 * Penerima dilewatkan SUDAH ter-resolve (lihat listBlastContacts) agar
 * fungsi ini murni orkestrasi antre + audit dan mudah diuji.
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
  const enqueuedIds: string[] = [];
  for (const r of input.recipients) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- FIFO: urutan antrean = urutan daftar penerima, dijaga oleh createdAt yang berurutan
    const row = await enqueueWhatsappMessage(userId, orgId, {
      phone: r.phone,
      message,
    });
    enqueuedIds.push(row.id);
  }
  await recordAudit({
    orgId,
    userId,
    action: "whatsapp.blast.send",
    entity: "whatsapp_outbox",
    entityId: null,
    metadata: {
      count: enqueuedIds.length,
      ratePerMinute,
      intervalMs,
      phones: maskedPhoneSample(input.recipients.map((r) => r.phone)),
    },
  });
  return { enqueuedIds, count: enqueuedIds.length, ratePerMinute, intervalMs };
}
