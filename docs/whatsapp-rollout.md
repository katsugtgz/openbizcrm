# WhatsApp Rollout — notifikasi, auto-reply, blast (issue #15)

> **PERINGATAN BAN-RISK (story 84, keputusan accepted-risk #11 R3):**
> Socket Baileys memakai koneksi WhatsApp non-resmi — nomor bisnis berisiko
> dibatasi atau diban, terutama saat volume tiba-tiba (blast) atau pola
> seperti spam. Mitigasi wajib: kirim HANYA lewat outbox
> (`src/lib/whatsapp/service.ts`, klaim atomik + pacing worker
> `minIntervalMs`), JANGAN tembak socket/API langsung, patuhi laju di bawah,
> dan naikkan laju hanya setelah review. Peringatan yang sama ada di header
> `service.ts` agar selalu terlihat di kode.

## Urutan rilis (terkunci dari #11)

1. **Notifikasi** (`src/lib/whatsapp/notify.ts`) — "slip gaji siap" (story 80)
   dan pengumuman (story 81). Rilis pertama.
2. **Auto-reply** (`auto-reply.ts` + mesin cocok murni `match.ts`, story 82) —
   rilis setelah notifikasi stabil, review sendiri.
3. **Blast** (`blast.ts`, story 83) — TERAKHIR, setelah notify + auto-reply
   stabil, review sendiri. Blast tidak mendarat sebelum keduanya stabil.

Fondasi sesi/outbox (`service.ts`, `session-state.ts`, `worker.ts`) sudah ada
sejak sebelum scope ini; tidak ada item WA lain di PR track Phase 1.

## Pola yang dipertahankan

- **Org-guard**: semua mutasi `requireOrgRole` (notify = member, auto-reply
  CRUD + blast = admin); fungsi worker/socket-level (`findAutoReply`,
  `claimOutbox`, …) system-level dengan `orgId` dari sisi server.
- **FIFO**: antrean outbox dikuras `asc(createdAt)`; notify/blast mengantre
  sesuai urutan daftar penerima.
- **Idempotent resolve**: `resolveOutbox` terminal per baris (sent/failed tak
  berubah); klaim atomik mencegah kirim ganda antar-worker.
- **Masking**: audit member-readable memakai `maskPhone` /
  `redactSenderError` — nomor mentah tidak pernah masuk metadata audit
  (`notifyAnnouncement`, `sendBlast` hanya menyimpan hitungan + sampel samar).

## Pemakaian

```ts
import { notifyPayslipReady, notifyAnnouncement } from "@/lib/whatsapp/notify";
import { sendBlast, listBlastContacts, blastIntervalMs } from "@/lib/whatsapp/blast";

// Slip gaji siap (story 80) — dipanggil payroll setelah run sukses.
await notifyPayslipReady(userId, orgId, {
  phone: "081234567890", // dinormalisasi -> 6281234567890
  employeeName: "Sinta",
  periodLabel: "Januari 2026",
  companyName: "PT Maju",
});

// Pengumuman (story 81) — nomor invalid dilewati, dilaporkan samar.
const { enqueued, skippedMasked } = await notifyAnnouncement(userId, orgId, {
  phones: staffPhones,
  title: "Libur Bersama",
  body: "Kantor tutup Jumat.",
});

// Blast (story 83) — admin saja, maks 500 penerima/panggilan.
const contacts = await listBlastContacts(userId, orgId); // crm_contacts bernomor
await sendBlast(userId, orgId, {
  recipients: contacts,
  message: "Promo akhir tahun!",
});
// Worker WAJIB pacing saat blast (lihat bawah).
await drainOutbox(userId, orgId, sender, {
  minIntervalMs: blastIntervalMs(20), // 3000ms, dari BLAST_DEFAULT_RATE_PER_MINUTE
});
```

Auto-reply (story 82): CRUD via `createAutoReplyRule` / `updateAutoReplyRule`
/ `deleteAutoReplyRule` / `listAutoReplyRules` (admin, maks 100 aturan/org);
evaluasi pesan masuk via `findAutoReply(orgId, teks)` (system-level).
Jenis cocok: `exact` / `contains` / `prefix` / `regex` (case-insensitive;
regex rusak tidak pernah cocok — fail-closed). Prioritas kecil menang.

## Rate limit blast

- `BLAST_MAX_RECIPIENTS = 500` per panggilan `sendBlast` (bagi kampanye besar
  jadi beberapa blast).
- `BLAST_DEFAULT_RATE_PER_MINUTE = 20` (interval 3 detik) — laju anjuran awal;
  `planBlast(jumlah, laju)` memberi estimasi durasi.
- Penegakan di **worker drain** (`drainOutbox` opts `minIntervalMs` /
  `maxMessagesPerDrain`), bukan saat antre — `sendBlast` hanya mengantre
  cepat. Menjalankan worker tanpa pacing saat blast = pelanggaran ban-risk.

## Followup wiring (di luar scope impl-wa)

- **Migrasi tabel auto-reply**: SELESAI — definisi pindah ke
  `src/db/schema.ts` (`whatsapp_auto_reply_rules` + enum
  `whatsapp_match_type`), migrasi `drizzle/0034_powerful_dracula.sql`;
  `src/lib/whatsapp/tables.ts` dihapus.
- **Wiring payroll**: `src/lib/payroll/service.ts` `runPayroll()` memanggil
  `notifyPayslipReady` per karyawan setelah commit sukses. BUTUH sumber nomor
  HP staf — tabel karyawan saat ini TANPA kolom phone (hanya
  `crm_contacts.phone` yang ada).
- **Wiring pengumuman**: `src/lib/review/service.ts` `createAnnouncement()`
  memanggil `notifyAnnouncement` (daftar nomor staf — sumber sama seperti di
  atas).
- **Wiring socket**: proses Baileys (terpisah, out-of-scope) memanggil
  `findAutoReply(orgId, teks)` untuk pesan masuk dan mengantrekan balasan
  lewat `enqueueWhatsappMessage`; HTTP/API-route untuk notify bila dibutuhkan
  (`src/app/api/…` di luar kepemilikan scope ini).
- **Idempotensi notify**: `notify*` mengandalkan pemanggil ("panggil sekali
  per event"); kunci dedupe kolom `dedupe_key` di outbox adalah followup bila
  dibutuhkan.
