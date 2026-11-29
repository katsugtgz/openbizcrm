# Review Gates per Track + Matriks Cakupan Seed

Stories 78–79, issue #14. Definisi objektif "Phase 1 selesai" per track:
tiap gate mencantumkan prasyarat data seed, jalur klik, dan hasil yang
diharapkan. Cakupan berlaku untuk tree ini; nomor baris `seed.ts` merujuk
pada revisi saat dokumen ditulis.

Sumber: `docs/cubic-pr2-findings.md` (Shell), `docs/cubic-pr8-findings.md`
(Finance), `docs/cubic-pr9-findings.md` (Collaboration),
`docs/SPEC-shell-and-tracks.md` (stories), `src/db/seed.ts`,
issue #13 (scope seed, `impl-seed`).

Aturan cakupan: gate hanya mencakup rute yang sudah ada (37 `page.tsx`
di `src/app`, nav `src/components/app-shell.tsx:48-68`). Modul SPEC yang
belum punya UI (shift, WFH, reimbursement, kantin, rekrutmen, penalti)
tidak punya gate UI dan tidak memblokir Phase 1.

Prasyarat umum semua gate: `bun run db:seed` sukses pada org demo
PT Contoh Sejahtera (`contoh-sejahtera`), lalu login sebagai salah satu
seed user (owner `owner@contoh.co.id`, admin, member).

## G1 — Shell

Prasyarat seed (`src/db/seed.ts:112-242`): 1 org + `workos_org_id`
backfill, 2 branch (Kantor Pusat, Cabang Surabaya), 3 users
(owner/admin/member) + memberships, 1 audit sample.

Seed guards (bagian dari gate ini):

- `assertSeedAllowed` (`seed.ts:63-71`): tolak `NODE_ENV=production`
  kecuali `ALLOW_SEED=1`.
- Advisory lock + idempotensi (`seed.ts:107-110` dan tiap
  `onConflictDoNothing`, mis. `:122`, `:170-172`, `:216-218`): dua
  invokasi bersamaan aman, rerun tidak menambah baris.
- Tabrakan `ORG_WORKOS_ID` (`seed.ts:55`, `:134-163`): org lain yang
  sudah memegang id → seed memakai sufiks deterministik `-alt`,
  tidak mencuri dan tidak gagal.

Jalur klik: `/login` → `/dashboard`; avatar → menu pengguna;
navigasi tiap label menu.

Hasil harapan: dashboard tampil tanpa redirect balik ke `/`;
menu pengguna menampilkan nama + email; tiap item nav mengarah ke
rutenya (kecuali Pengaturan `#` yang memang placeholder).

## G2 — HRM

Prasyarat seed: departemen/posisi/karyawan/presensi/cuti/payroll
(`seed.ts:914-1191`) + kursus/materi/completion, 1 pengumuman,
form+periode+assignment+respons review360 (`seed.ts:689-912`).

| Jalur klik | Hasil harapan |
| --- | --- |
| Karyawan → `/karyawan` | 3 karyawan: EMP-001 Andi Member, EMP-002 Dewi Lestari, EMP-003 Rudi Hartono; `/karyawan/[id]` tampil |
| Presensi → `/presensi` | Baris presensi seed (EMP-001 ontime ×2, EMP-002 late + lembur 60 mnt) |
| Cuti → `/cuti` | Saldo tahun berjalan 12/12 per karyawan + 1 pengajuan cuti EMP-002 |
| Penggajian → `/penggajian` | 1 run draft bulan berjalan + slip per karyawan; net = gross − deduksi (engine TER PPh 21 + BPJS) |
| Pelatihan → `/pelatihan`, LMS → `/lms` | Kursus "Onboarding Karyawan" + Modul 1; completion member tampil |
| Penilaian 360 → `/penilaian` | Periode "Review Kinerja Q4" open; assignment self (submitted) + supervisor (pending) |
| Pengumuman → `/pengumuman` | 1 pengumuman "Selamat Datang di OpenBizCRM" |
| Formulir → `/formulir` | Form "Review Kinerja 360" Aktif + tautan publik `/r/<slug>` |

## G3 — CRM + Proyek

Prasyarat seed: 2 companies, 3 contacts, 1 pipeline + 6 stages,
5 deals, 4 activities (`seed.ts:244-497`); 2 projects, 10 tasks,
1 template Daily Standup, 3 baris timesheet (`seed.ts:499-687`).

| Jalur klik | Hasil harapan |
| --- | --- |
| CRM → `/crm` | Board 5 deals tersebar di 5 stage ("Implementasi POS 10 Outlet" … "Upgrade Hardware Server" Close Won) |
| `/crm/perusahaan` | PT Maju Bersama (Retail), CV Tekno Nusantara (Teknologi) + kontaknya |
| `/crm/[dealId]` deal pertama | 4 activities: call, meeting, task, note |
| Proyek → `/proyek`, `/proyek/[projectId]` | PRJ-001 aktif (tertaut PT Maju Bersama) + PRJ-002 planning; Kanban 10 tasks lintas status |
| `/proyek/timesheet` | 3 baris timesheet tertutup (95/40/65 mnt) |
| `/proyek/harian` | Template "Daily Standup" tersedia untuk generate harian |

## G4 — Finance

Prasyarat seed: CoA 8 akun kode kanonik, jurnal #1 balanced
(Dr Kas = Cr Pendapatan Jasa Rp5jt), INV-001 draft PPN 11%
(10jt + 1,1jt = 11,1jt) (`seed.ts:1193-1356`). Blok finance lanjutan
(`src/db/seed-finance.ts`, dipanggil `seed.ts` setelah blok invoice)
menambah 4 akun (1-2000, 1-2100, 5-2100, 5-3000), setoran modal awal
Rp250jt (Dr 1-1100 / Cr 3-1000), 3 aset tetap dengan jurnal perolehan
(Dr 1-2000 / Cr 1-1100 Rp108jt total) + jurnal depresiasi kumulatif
(Rp8jt total), pendapatan jasa periode lalu Rp20jt (Dr 1-1100 / Cr
4-1000), 4 baris anggaran bulan berjalan, dan 1 jurnal beban operasional
bulan berjalan (Dr 5-2000 / Cr 1-1000 Rp3,2jt). Total 10 jurnal posted.

| Jalur klik | Hasil harapan |
| --- | --- |
| Akuntansi → `/akuntansi` | KPI Total Aset Rp263,8jt, Ekuitas + Laba Rp263,8jt, Laba Bersih +Rp13,8jt; tombol "Anggaran" menuju `/akuntansi/anggaran` |
| `/akuntansi/jurnal` | Entri #1 "Penerimaan kas jasa konsultasi" posted + 2 baris `code name` (bukan UUID); entri #2–#10 finance seed (modal awal, 3 perolehan aset, 3 depresiasi, pendapatan periode lalu, beban operasional) juga posted |
| `/akuntansi/buku-besar` | Agregat per entri, saldo berjalan deterministik |
| `/akuntansi/laporan` | Laba Rugi berlabel eksplisit kumulatif/periode; neraca dari satu snapshot; teks "Neraca seimbang." tetap setelah entri seed |
| Faktur → `/faktur`, `/faktur/[invoiceId]` | INV-001 draft Rp11,1jt + 1 item; tombol kirim (send) dapat dipakai karena kode akun kanonik |
| POS → `/pos` | PARTIAL: tanpa seed — gate = empty-state tampil + tambah produk manual lalu checkout (lihat matriks) |
| `/akuntansi/aset` | 3 aset aktif: MacBook Pro Tim Engineering (tersusut Rp3jt), Server Rack Kantor Pusat (Rp4,5jt), AC Split Ruang Meeting (Rp500rb); beban 5-3000, akumulasi 1-2100 |
| `/akuntansi/anggaran` | Bulan berjalan: 4 baris anggaran (5-1000 Rp30jt, 5-2000 Rp10jt, 5-2100 Rp7,5jt, 5-3000 Rp2,5jt); Aktual 5-2000 Rp3,2jt = realisasi 32%, tiga akun lain 0%; admin bisa set/ubah anggaran lewat dialog "Atur Anggaran", member tidak melihat dialog |

Budget (`src/lib/budget/service.ts`) kini punya halaman
`/akuntansi/anggaran` dan seed (issue #24). Gate di atas menjawab finding
`budget/service.ts:1` di pr8 (wiring UI) dan follow-up #13 (seed budget).

## G5 — Collaboration

Prasyarat seed: 1 percakapan grup "Umum" + 3 anggota + 3 pesan,
1 folder "Dokumen Umum" + 1 file "SOP Kerja.txt"
(`seed.ts:1358-1488`).

| Jalur klik | Hasil harapan |
| --- | --- |
| Obrolan → `/obrolan` | Channel "Umum" tampil dengan 3 pesan seed; kirim pesan baru tampil |
| Cloud → `/cloud` | Folder "Dokumen Umum" berisi "SOP Kerja.txt"; kuota tampil basis 1024 |
| Laporan → `/laporan` | Kartu lintas modul terisi dari seed lain (presensi hari ini, deal terbuka, pendapatan MTD, kursus, pengumuman) |

## Matriks seed-vs-gate

Status: FULL = seed menutup gate minimal; PARTIAL = gate lolos via
empty-state + input manual; NOL = tak ada seed dan tak ada gate P1.
Sel PARTIAL/NOL dalam scope Phase 1 menunjuk ke #13.

| Area gate | Seed | Status | Tindak lanjut |
| --- | --- | --- | --- |
| G1 Shell org/branch/user/audit + guards | `seed.ts:55-242` | FULL | — |
| G2 karyawan/presensi/cuti/payroll | `seed.ts:914-1191` | FULL | — |
| G2 LMS/pengumuman/penilaian/formulir | `seed.ts:689-912` | FULL | — |
| G3 CRM | `seed.ts:244-497` | FULL | — |
| G3 proyek/tasks/timesheet | `seed.ts:499-687` | FULL | — |
| G4 akuntansi/jurnal/buku besar/laporan/faktur | `seed.ts:1193-1356` | FULL | — |
| G4 POS | NOL | PARTIAL | #13 follow-up: seed produk + penjualan contoh |
| G4 aset tetap | `src/db/seed-finance.ts` (modal awal, 3 aset + perolehan + 3 depresiasi, pendapatan periode lalu) | FULL | — |
| G4 anggaran (`/akuntansi/anggaran`) | `src/db/seed-finance.ts` (4 baris, 1 periode) + jurnal beban operasional | FULL | — |
| G5 obrolan/cloud/laporan | `seed.ts:1358-1488` + turunan | FULL | — |

## Batas Phase 1 vs Phase 3

Tidak ada gate Phase 1 bergantung pada item Phase 3 (per #11 Gap 3):
Jitsi video meeting (story 64), WhatsApp notifikasi/blast/auto-reply
(65–67), AI recap/assistant (69–70). Verifikasi: tidak ada rute
`page.tsx` maupun item nav untuk Jitsi/WA/AI (37 `page.tsx`
diinventarisasi; nav di `app-shell.tsx:48-68`). WhatsApp worker
(`src/lib/whatsapp/`) adalah kode lib tanpa gate UI. Item P3 berstatus
NOL by design — eksplisit di luar gate, bukan gap.

## Menjalankan gate

1. `bun run db:seed` (±18 tabel terisi; rerun idempotent — bukti di
   `.integration/impl-seed.json`). Seed kedua juga idempoten untuk seed
   finance: `fixed_assets` tetap 3 baris dan `budgets` tetap 4 baris.
2. Jalankan app, login, telusuri tiap jalur klik di G1–G5.
3. Tandai gate lolos hanya jika tiap "hasil harapan" terlihat.
