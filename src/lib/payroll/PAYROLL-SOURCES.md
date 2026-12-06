# Payroll Reference Sources — diperbarui sesuai PP 58/2023 & PMK 168/2023

Semua tabel PPh 21 TER dan BPJS di `reference-tables.ts` diselaraskan dengan lampiran regulasi resmi Indonesia (H19).

## PPh 21 TER — PP 58/2023 jo. PMK 168/2023 (berlaku 1 Jan 2024)

- **TER Bulanan (`TER_BULANAN_A`, `TER_BULANAN_B`, `TER_BULANAN_C`, `TER_BULANAN`)**:
  - **Kategori A** (44 lapisan, 0% s.d. 34%, batas 0% ≤ Rp5.400.000): `TK/0`, `TK/1`, `K/0`.
  - **Kategori B** (40 lapisan, 0% s.d. 34%, batas 0% ≤ Rp6.200.000): `TK/2`, `TK/3`, `K/1`, `K/2`.
  - **Kategori C** (41 lapisan, 0% s.d. 34%, batas 0% ≤ Rp6.600.000): `K/3` (serta `K/I/0..K/I/3` yang memiliki PTKP gabungan ≥ K/3).
  - Dasar pengenaan bulanan mencakup gaji prorasi + lembur + iuran BPJS Kesehatan pemberi kerja (4%) + THR/bonus pada bulan diterima (PMK 168/2023 Pasal 15).
  - Catatan: rekonsiliasi akhir tahun (masa pajak Desember menggunakan tarif progresif Pasal 17 UU PPh) dicatat sebagai pengembangan lanjutan; engine saat ini menerapkan TER bulanan konsisten untuk pemotongan periodik.
- **TER Harian (`TER_HARIAN`)**: PP 58/2023 Pasal 2(2) untuk Pegawai Tidak Tetap (≤ Rp450.000 = 0%; > Rp450.000 s.d. Rp2.500.000 = 0,5%). Tidak lagi dipakai untuk THR Pegawai Tetap.

## BPJS Kesehatan — 4% + 1% (PNS/TNI/Polri 2% + 1%)

- Sumber: PP 86/2015 jo. PP 37/2021. Batas upah kelas 1 = Rp12.000.000. Iuran 4% pemberi kerja termasuk objek penghasilan bruto PPh 21.

## BPJS Ketenagakerjaan (PP 86/2013 jo. PP 45/2015, PP 46/2015)

- **JHT** (PP 46/2015): 3,7% pemberi kerja + 2% pegawai, **tanpa batas atas upah**.
- **JP** (PP 45/2015): 2% pemberi kerja + 1% pegawai, dibatasi `BPJS_TK.wageCapJp` = Rp10.547.400 (efektif Maret 2025).
- **JKK**: 5 kelas risiko (0,24 / 0,54 / 0,96 / 1,26 / 1,74%), ditanggung pemberi kerja, tanpa batas upah.
- **JKM**: 0,3%, ditanggung pemberi kerja, tanpa batas upah.

## Lembur — UU 13/2003 Pasal 78(2) + PP 35/2021 (+ SE-3/MEN/1997 untuk pola 5 hari)

- Upah/jam = 1/173 × upah bulanan (173 = 25 × 7 + 52/12). Terverifikasi via ringkasan PP 35/2021 (1 sumber online); kedua sumber resmi (peraturan.go.id) belum diakses.
- Hari kerja biasa: 1,5× (jam ke-1), 2× (jam ke-2 dst). Konsisten antara tugas & ringkasan online.
- Hari libur/hari istirahat: tugas meminta 2× (jam 1–8), 3× (jam 9–12), 4× (jam 13+). Ringkasan online (formel B, pola 6 hari) cocok untuk jam 1–8 = 2×, jam 9–12 = 3×; jam 13+ = 4× cocok pola lanjutan. Untuk pola 5 hari, Kepmenaker 102/2004/SE-3/MEN/1997 memakai tabel berbeda (jam ke-8 libur = 1,5×). Kode memakai tabel 6-hari sesuai tugas; dokumentasikan pilihan ini di UI bila relevan.

## THR — Perpres 20/2018

- Proporsional: (masa kerja bulan) / 12 × upah bulanan, untuk masa kerja ≥ 1 bulan & < 12 bulan. ≥ 12 bulan: upah bulanan penuh. Angka = brief tugas + Perpres 20/2018 (umum diketahui). Verifikasi PENDING.

## UMP/UMK 2026

- **Tidak di-hardcode** di mana pun. Konfigurasi input dari pengguna/DB; angka per provinsi tidak tersedia/terverifikasi.

## Konvensi

- Persentase = **basis poin (bps)** integer: 370 = 3,7%; 30 = 0,3%.
- Uang = **integer rupiah** selalu (`assertSafeAmount`, `src/lib/money.ts`).
- Pemotongan/bulan dibulatkan ke rupiah terdekat; deklarasikan strategi pembulatan di pemanggil (round-half-up vs floor) bila berbeda.
