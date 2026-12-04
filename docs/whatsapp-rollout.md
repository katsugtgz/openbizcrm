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
import {
  sendBlast,
  listBlastContacts,
  blastIntervalMs,
} from "@/lib/whatsapp/blast";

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
- `bun run wa:worker` selalu memakai pacing `WA_MIN_INTERVAL_MS` (bawaan
  3000ms) pada transport `baileys` (lihat "Menjalankan worker").

## Menjalankan worker (issue #22)

`bun run wa:worker` menjalankan `src/lib/whatsapp/worker.ts` di luar proses
Next.js. Worker menguras outbox tiap 5 detik. Pada transport `baileys`, worker
juga membuka satu socket Baileys per org (`src/lib/whatsapp/baileys.ts`).
Route Next.js tidak mengimpor kedua file itu, jadi modul `baileys` tidak masuk
ke bundle aplikasi.

| Variabel                              | Diperlukan          | Isi                                                                                                          |
| ------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------ |
| `WORKER_USER_ID`                      | Selalu              | UUID user internal. Harus anggota dari setiap org yang diurus, karena mutasi sesi dan outbox dijaga per org. |
| `WORKER_ORG_ID` atau `WORKER_ORG_IDS` | Selalu              | UUID org internal. `WORKER_ORG_IDS` dipisah koma.                                                            |
| `WA_AUTH_DIR`                         | Transport `baileys` | Folder induk creds. Worker menyimpan satu folder per org di bawahnya.                                        |
| `WA_TRANSPORT`                        | Tidak               | `baileys` atau `stub`. Kosong berarti otomatis.                                                              |
| `WA_MIN_INTERVAL_MS`                  | Tidak               | Jeda minimal antar-kirim dalam ms. Bawaan 3000. Nilai 0, negatif, atau bukan angka kembali ke bawaan.        |

### Memilih transport

| `NODE_ENV`          | `WA_TRANSPORT`        | `WA_AUTH_DIR` | Hasil                |
| ------------------- | --------------------- | ------------- | -------------------- |
| development         | kosong                | kosong        | `stub`               |
| development         | kosong                | diisi         | `baileys`            |
| development         | `stub`                | apa pun       | `stub`               |
| development         | `baileys`             | apa pun       | `baileys`            |
| lainnya atau kosong | `baileys` atau kosong | apa pun       | `baileys`            |
| lainnya atau kosong | `stub`                | apa pun       | worker menolak start |
| apa pun             | nilai lain            | apa pun       | worker menolak start |

`stub` menandai setiap pesan `sent` tanpa mengirim. Karena itu stub hanya sah
dengan `NODE_ENV=development`. Bun tidak mengisi `NODE_ENV` untuk `bun run`,
jadi perintah stub harus menyetelnya sendiri.

```bash
# Dry-run: pesan ditandai sent tanpa terkirim.
NODE_ENV=development bun run wa:worker

# Socket nyata di mesin dev. Pakai nomor uji, bukan nomor bisnis.
WA_TRANSPORT=baileys WA_AUTH_DIR="$HOME/.openbizcrm/wa" bun run wa:worker

# Produksi.
NODE_ENV=production WA_AUTH_DIR=/var/lib/openbizcrm/wa bun run wa:worker
```

### Sambung pertama

1. Isi `WORKER_USER_ID` dan org, lalu jalankan worker. Setiap org tanpa creds
   mendapat QR. Status sesi berubah dari `disconnected` ke `qr`, dan payload
   QR tersimpan di `whatsapp_sessions.qr_code`.
2. Selama belum dipindai, Baileys memunculkan QR baru tiap 20 detik. Worker
   menulis payload baru tanpa mengubah status (`updateSessionQr`).
3. Setelah dipindai, status menjadi `connecting` lalu `connected`, dan
   `whatsapp_sessions.phone` terisi nomor akun.
4. `creds.json` di `WA_AUTH_DIR/<orgId>` menyimpan sesi. Start berikutnya
   tersambung tanpa QR.

Halaman admin `/whatsapp` (dan `/pengaturan`) menampilkan status sesi,
payload QR dalam SVG ISO/IEC 18004 scannable (dibangun in-process via paket
`qrcode`), dan tombol pairing/putuskan sesi melalui endpoint
`GET/POST /api/whatsapp/session` (wajib role `admin`+).

### Putus dan sambung ulang

- `connection: close` menandai socket tidak tersedia seketika. Sender
  mengembalikan `Socket WhatsApp terputus.` tanpa menyentuh socket, dan baris
  outbox dicoba lagi. Status sesi menjadi `disconnected`.
- Sambung ulang memakai backoff 1, 2, 4, 8 detik dan seterusnya, dibatasi 60
  detik. Hitungan direset setelah tersambung.
- Retry outbox memakai backoff sendiri: 10, 20, 40, 60 detik sebelum percobaan
  ke-2 sampai ke-5. Tanpa itu, socket yang mati 25 detik menghabiskan seluruh
  5 percobaan.
- `loggedOut` (401) tidak disambung ulang. Hapus `WA_AUTH_DIR/<orgId>` lalu
  restart worker untuk mendapat QR baru.
- `connectionReplaced` (440) tidak disambung ulang. Penyebabnya creds yang
  sama dipakai proses lain, jadi jalankan paling banyak satu worker per org.

### Menghentikan worker

`SIGINT` dan `SIGTERM` menghentikan drain setelah kiriman yang sedang
berjalan selesai, menutup socket tanpa logout, dan menyetel status sesi ke
`disconnected`. Creds tetap tersimpan.

### Pengujian socket & env produksi

- **Live-socket test (`src/lib/whatsapp/baileys.live.test.ts`):** memakai
  `WebSocketServer` (`ws`) in-process di `127.0.0.1:0` untuk menguji siklus
  QR -> connecting -> connected, `drainOutbox`, auto-reply, reconnect backoff,
  dan `401 loggedOut`. Uji smoke ke jaringan WhatsApp nyata dipagar di
  `RUN_WA_LIVE_TEST=1`.
- **Env produksi worker:** set `WORKER_USER_ID` (UUID user internal dengan
  minimal peran `member` pada tiap org yang diurus; endpoint UI
  `/api/whatsapp/session` tetap mewajibkan `admin`+), `WORKER_ORG_IDS` (atau
  `WORKER_ORG_ID`), dan `WA_AUTH_DIR` (volume persisten di luar repo). Status
  aktif worker dideteksi lewat heartbeat DB `whatsapp_sessions.worker_heartbeat_at`
  sehingga tetap akurat di deployment split-host/multi-org. `baileys` dan
  `worker.ts` tidak pernah diimpor ke route Next.js.

## Followup wiring (di luar scope impl-wa)

- **Migrasi tabel auto-reply**: SELESAI — definisi pindah ke
  `src/db/schema.ts` (`whatsapp_auto_reply_rules` + enum
  `whatsapp_match_type`), migrasi `drizzle/0034_powerful_dracula.sql`;
  `src/lib/whatsapp/tables.ts` dihapus.
- **Wiring HR (issue #21)**: SELESAI — kolom `employees.phone`,
  `employees.wa_notify_opt_in`, dan `organizations.wa_notify_enabled`
  ditambah lewat migrasi `drizzle/0035_flashy_scourge.sql`; hook event HR
  aktif untuk absensi terlambat (`src/lib/attendance/service.ts`), payroll
  final (`src/lib/payroll/service.ts`), dan penalti diterbitkan
  (`src/lib/penalty/service.ts`) melalui `src/lib/whatsapp/hr-notify.ts`.
- **Wiring pengumuman**: SELESAI — `createAnnouncement()` di
  `src/lib/review/service.ts` mengirim notifikasi best-effort secara
  chunked (`500` per batch) ke karyawan opt-in melalui `notifyAnnouncement`
  dengan `dedupePrefix: "ann:" + row.id`, tanpa pernah menggagalkan pembuatan
  pengumuman saat WA terputus/nonaktif.
- **Wiring socket & UI session**: SELESAI — `GET/POST /api/whatsapp/session`,
  komponen `WaSessionPanel`, dan halaman `/whatsapp` menyediakan tampilan QR
  scannable, status worker, dan aksi `request_qr` / `disconnect`.
- **Idempotensi notify (`dedupe_key`)**: SELESAI — kolom `whatsapp_outbox.dedupe_key`
  - indeks unik parsial `(org_id, dedupe_key) WHERE dedupe_key IS NOT NULL`
    menjamin notifikasi HR (`payslip:*`, `late:*`, `penalty:*`) dan pengumuman
    (`ann:<id>:<phone>`) idempoten per organisasi.
