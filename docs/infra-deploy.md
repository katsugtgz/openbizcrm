# Infra Deploy: Neon Singapore, Split Pages-vs-Vercel, Escape Hatch Ably

Stories 85–87, issue #16. Keputusan infra Gap 4 (#11) yang tidak boleh
hilang: region database prod, tempat prod boleh di-deploy, dan jalur
keluar bila Ably free tier kekecilan. Tidak ada perubahan kode realtime
di issue ini — no-op + never-fail yang sudah ada dipertahankan
(`src/lib/chat/realtime.ts`: `ABLY_API_KEY` kosong → no-op dengan
sekali `console.warn`; publish gagal/timeout 10 dtk → warn, pesan
tetap tersimpan).

## 1. Neon prod = region Singapore (story 85)

Database prod dipin ke **Neon region AWS `ap-southeast-1` (Singapore)** —
latensi terendah ke Indonesia. "Neon" saja tidak cukup sebagai keputusan.

**Mekanisme pin: docs-only** (tanpa validasi host region di kode).
Alasan: region adalah keputusan provisioning-time, bukan invarian runtime
— DB di region salah tetap berfungsi benar, hanya lebih lambat, sehingga
fail-fast saat startup menghukum latensi dengan total outage. Pemetaan
hostname → region (`ep-*.ap-southeast-1.aws.neon.tech`) adalah konvensi
penamaan yang tidak dikontrakkan Neon; match substring bisa salah positif
(custom domain, sufiks `-pooler`, format masa depan). Validasi
warn-only menambah noise tanpa enforcement. Keputusan diabadikan di sini

- checklist setup di bawah.

Checklist setup Neon prod:

1. Buat proyek Neon di region **AWS Asia Pacific (Singapore)** /
   `ap-southeast-1`.
2. Pastikan connection string endpoint mengandung `ap-southeast-1`
   (termasuk varian `-pooler`).
3. Set di environment prod: `DATABASE_URL=<neon-singapore-url>`,
   `DB_DRIVER=neon` (lihat `src/db/index.ts`: auto-Neon mengikuti host
   URL; override eksplisit menghilangkan ambiguitas).

## 2. Split deploy: Pages prod, Vercel demo saja (story 86)

| Aspek              | Cloudflare Pages                               | Netlify Showcase                                                                  | Vercel Hobby                                                                                                                |
| ------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Peran              | **Prod** — satu-satunya target deploy produksi | **Showcase / Demo** — live preview interaktif dengan login multi-peran            | **Demo saja** — link coba/pratinjau non-komersial                                                                           |
| Boleh revenue use? | Ya                                             | Sesuai paket Netlify (target ini untuk showcase)                                  | **Tidak — ToS paket Hobby hanya untuk penggunaan personal non-komersial; pemakaian komersial/revenue wajib paket berbayar** |
| Database           | Neon Singapore (`DB_DRIVER=neon`)              | Neon Singapore (`DB_DRIVER=neon`)                                                 | Bebas (jangan colok DB prod)                                                                                                |
| `AUTH_FAKE`        | **Jangan pernah `1` di prod**                  | Tetap `0` / tidak diset (`AUTH_FAKE=1` selalu ditolak di `NODE_ENV=production`)   | Boleh `1` hanya untuk non-prod preview                                                                                      |
| `SHOWCASE_MODE`    | **Jangan pernah `1` di prod**                  | `1` (opsional, hanya aktif bila kredensial WorkOS kosong; terikat allowlist seed) | Opsional `1` untuk demo tanpa WorkOS                                                                                        |

Larangan: tidak ada deploy "sementara" prod ke Vercel Hobby — selain
melanggar ToS, ia mengikat dependensi deploy ke platform yang salah.
Bila butuh URL prod kedua, tambah target prod yang ToS-nya mengizinkan
(revenue use), bukan Vercel Hobby.

## 2A. Netlify Showcase Setup (`netlify.toml`, Next 16.4.6)

Konfigurasi Netlify berada di `netlify.toml` pada root repositori:

```toml
[build]
  command = "npx next build"
  publish = ".next"

[build.environment]
  NODE_VERSION = "22"

[[plugins]]
  package = "@netlify/plugin-nextjs"
```

Catatan runtime dan Next.js `16.4.6`:

- **Build & Runtime Node 22:** `npx next build` selalu berjalan di atas Node 22
  (bukan runtime Bun) dan tidak bergantung pada ketersediaan binary `bun` di
  build image Netlify.
- **Cache Components & Proxy:** `next.config.ts` mengaktifkan
  `cacheComponents: true` dan `partialPrefetching: true`, sementara
  `src/proxy.ts` menggantikan `middleware.ts` untuk AuthKit guard (graceful
  no-op saat WorkOS belum dikonfigurasi). Halaman `/login` mengevaluasi
  `isDemoLoginActive()` di dalam `<Suspense>` saat request agar nilai
  `SHOWCASE_MODE=1` di runtime Netlify tidak membeku saat build.
- **Autentikasi Showcase:** `AUTH_FAKE=1` tetap fail-closed di
  `NODE_ENV=production`. Untuk showcase publik tanpa WorkOS, set
  `SHOWCASE_MODE=1` secara eksplisit. Mode showcase otomatis nonaktif bila
  kredensial WorkOS hadir, dan selalu terikat allowlist `FAKE_USERS`
  (`seed-owner-1`, `seed-admin-1`, `seed-member-1`).

### Environment Variables Netlify Showcase

| Variabel              | Wajib / Opsional | Keterangan                                                                                             |
| --------------------- | ---------------- | ------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`        | **Wajib**        | Connection string Neon Singapore (`ap-southeast-1`)                                                    |
| `DB_DRIVER`           | **Wajib**        | Set `neon` untuk driver serverless Neon                                                                |
| `SHOWCASE_MODE`       | **Wajib (demo)** | Set `1` untuk mengaktifkan kartu login siap-klik di `/login` tanpa WorkOS                              |
| `NEXT_PUBLIC_APP_URL` | Disarankan       | URL publik site Netlify (dipakai redirect/CSRF origin)                                                 |
| `ALLOW_SEED`          | Sementara        | Set `1` **hanya** saat menjalankan `bun run db:seed` awal terhadap DB showcase, lalu hapus             |
| `AI_GATEWAY_URL`      | Opsional         | Gateway AI kompatibel OpenAI (HTTPS). Kosong → `/asisten` & API AI menampilkan panduan setup (`503`)   |
| `JITSI_DOMAIN`        | Opsional         | Host server Jitsi Meet. Kosong → obrolan video menampilkan status konfigurasi tanpa request gagal      |
| `WA_WORKER_URL`       | Opsional         | Worker Baileys terpisah (tidak jalan di serverless Netlify). Kosong → panel WA tampilkan status worker |
| `ABLY_API_KEY`        | Opsional         | Realtime chat Ably. Kosong → no-op aman, pesan tetap tersimpan di Postgres                             |
| `R2_*`                | Opsional         | Cloudflare R2 untuk modul Cloud Drive                                                                  |

### Graceful Degradation Saat Layanan Eksternal Kosong

- **Tanpa `JITSI_DOMAIN`:** Tombol Video Meeting di `/obrolan` menampilkan panel
  informasi konfigurasi tanpa me-mount `<iframe>` atau mengirim request jaringan.
- **Tanpa `AI_GATEWAY_URL`:** Endpoint `/api/ai/*` mengembalikan `503` terstruktur
  dan UI `/asisten` menampilkan panduan konfigurasi yang jelas.
- **Tanpa `WA_WORKER_URL` / `WA_AUTH_DIR`:** Pengumuman dan HR notify tetap
  berhasil commit ke database; halaman `/pengaturan` dan `/whatsapp`
  menampilkan kesiapan worker secara jujur.

## 3. Escape hatch Ably → realtime self-host (story 87)

Transport realtime chat saat ini: **Ably** (`ably` di `package.json`,
publish REST one-shot per pesan via `publishChatMessage`).

- Kuota acuan free tier: **6 jt msg/bln, 200 koneksi konkuren**.
- Pemicu migrasi: mendekati/outgrow **200 koneksi konkuren** (bukan
  volume pesan — chat internal capai batas koneksi duluan).
- Jalur migrasi (tanpa aksi kini): **realtime self-host — server
  WebSocket Bun di VPS Jitsi (#11 3b)**, menggantikan publish/subscribe
  Ably dengan channel per-percakapan yang sama (`chat:conv:<id>`).
- Sampai pemicu tercapai: tetap Ably, tetap no-op + fallback bila
  kredensial/outage bermasalah. Keputusan ini dicatat agar tidak
  diperdebatkan ulang.

## 4. Recovery riwayat migrasi Drizzle (DB lama / non-sekuen)

Issue #23. `drizzle-kit migrate` memilih migrasi yang dijalankan dari satu
angka saja: `created_at` baris terakhir di `drizzle.__drizzle_migrations`,
dibandingkan dengan `when` setiap entri di `drizzle/meta/_journal.json`.
Kolom `hash` di tabel itu tidak pernah dibaca.

Akar masalahnya: `when` 0030, 0031, dan 0032 lebih kecil daripada `when` 0029.

| Migrasi                    | `when` sebelum perbaikan | `when` sekarang |
| -------------------------- | ------------------------ | --------------- |
| 0029_silky_marvel_zombies  | 1792700012000            | 1792700012000   |
| 0030_sturdy_jasper_sitwell | 1792540813752            | 1792700013000   |
| 0031_mean_kinsey_walden    | 1792541732802            | 1792700014000   |
| 0032_soft_the_fury         | 1792544415371            | 1792700015000   |
| 0033_abnormal_ironclad     | 1792711259564            | 1792711259564   |

Database yang sudah mencatat 0029 melewati 0030 sampai 0032, lalu mencatat
0033 dan 0034 karena `when` keduanya lebih besar. Schema database itu tidak
punya:

- kolom `whatsapp_outbox.claimed_at`;
- kolom `chat_messages.client_msg_id` dan constraint unik
  `chat_messages_conv_client_key_unique`;
- kolom `pos_sales.sale_date` dan index `pos_sales_org_sale_date_idx`;
- `NOT NULL` pada `ai_messages.org_id` dan
  `chat_conversation_members.org_id`, constraint
  `employees_org_user_unique`, dan sembilan FK komposit yang seharusnya
  `ON DELETE restrict` (`accounts_parent_org_fk`,
  `crm_deals_company_org_fk`, `crm_deals_contact_org_fk`,
  `employees_branch_org_fk`, `employees_department_org_fk`,
  `employees_position_org_fk`, `invoices_contact_org_fk`,
  `projects_company_org_fk`, `tasks_parent_org_fk`).

Jurnal sudah diperbaiki. Database yang belum melewati 0029 sekarang
menjalankan 0030 sampai 0032 berurutan lewat `bun run db:migrate` biasa.
Database yang sudah mencatat 0033 atau 0034 tetap melewati keduanya walau
jurnalnya benar, karena `created_at` terakhir mereka sudah lebih besar.
Database itu yang harus diperbaiki dengan skrip `scripts/db-migrate-repair.ts`.
Test di `scripts/db-migrate-repair.test.ts` gagal bila `when` di jurnal
berhenti naik.

### 4.1 Pakai skripnya

```
bun run db:migrate:repair              # dry run (default): cetak rencana, tidak menulis apa pun
bun run db:migrate:repair -- --apply   # jalankan rencana dalam satu transaksi
bun run db:migrate                     # setelah repair
```

Skrip membaca `DATABASE_URL`, sama seperti `bun run db:migrate`. Tanpa
flag apa pun ia hanya mencetak rencana. `--apply` menjalankan seluruh
rencana dalam satu transaksi; satu statement gagal berarti tidak ada yang
berubah, dan pesan errornya menyebut migrasi, nomor statement, dan baris
yang menghalangi. Exit code 0 berarti berhasil atau tidak ada yang perlu
diperbaiki, 1 berarti skrip menolak (ada `Refusing to change anything`)
atau transaksi gagal. Setelah `--apply` skrip membaca database sekali lagi
dan wajib mendapat rencana kosong.

Yang dikerjakan skrip untuk setiap keadaan database:

| Keadaan database                                                   | Rencana                                                                                     |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Kosong (tidak ada tabel, tidak ada riwayat)                        | Tidak ada; jalankan `bun run db:migrate` biasa.                                             |
| Dibuat `db:push`, tanpa baris riwayat                              | Catat 0000 sampai migrasi terakhir yang terlihat di schema.                                 |
| Riwayat mencatat 0029, 0033, 0034; 0030 sampai 0032 terlewat       | Jalankan statement 0030 sampai 0032 yang efeknya belum ada, lalu catat ketiganya.           |
| Baris riwayat 0030 sampai 0032 memakai `when` lama                 | Pindahkan `created_at` ke `when` yang baru. Tanpa ini Drizzle menjalankan ulang migrasinya. |
| Riwayat berhenti di 0013 karena 0014 gagal (duplikat kunci harian) | Jalankan `0015_daily-date-repair.sql` seluruhnya, lalu catat 0014 dan 0015.                 |
| Sudah konsisten                                                    | `Nothing to repair.`                                                                        |

Pemanggilan `--apply` kedua tidak menemukan apa pun. Skrip hanya
mengeksekusi statement persis dari file migrasi. Ia memilih statement yang
belum ada efeknya lewat katalog PostgreSQL, jadi tidak ada SQL perbaikan
yang digandakan di skrip.

### 4.2 Prosedur pada database lama

1. Backup dulu (misalnya `pg_dump`).
2. `bun run db:migrate:repair`. Baca rencananya: statement apa yang
   akan jalan, berapa migrasi yang dicatat, apa yang ditinggalkan untuk
   `bun run db:migrate`.
3. `bun run db:migrate:repair -- --apply`.
4. `bun run db:migrate`. Jalankan sekali lagi untuk memastikan exit code 0.

### 4.3 Batasan

1. `db:push` membuat schema tetapi tidak menjalankan statement data di
   migrasi 0014, 0015, 0024, 0029, dan 0030. Repair hanya menjalankan
   statement data 0030 (saat efek 0030 di schema belum lengkap) dan
   seluruh file 0015 (saat CHECK `tasks_daily_date_required` belum ada).
   Backfill 0024 dan 0029 tidak diulang.
2. Database `db:push` yang schema-nya lebih tua dari 0029 ditolak.
   Jalankan `bun run db:push` dulu untuk menyamakan schema, lalu repair.
3. `hash` di tabel riwayat adalah SHA-256 dari isi file SQL. Git mengubah
   baris baru antar-OS, jadi file yang sama punya hash berbeda di Windows
   dan Linux. Drizzle tidak memakai hash itu. Untuk baris `when` lama,
   skrip menerima hash dari salah satu bentuk baris baru.
4. Untuk Neon, pakai connection string yang sama dengan yang dipakai
   `bun run db:migrate`.
