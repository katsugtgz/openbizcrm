// Tabel referensi PPh 21 TER (PP 58/2023 & PMK 168/2023) + BPJS.
// Semua persentase disimpan sebagai basis points (bps) agar perhitungan tetap integer.
// Status verifikasi tiap angka: lihat src/lib/payroll/PAYROLL-SOURCES.md.

export type TerStatus =
  | "TK/0"
  | "TK/1"
  | "TK/2"
  | "TK/3"
  | "K/0"
  | "K/1"
  | "K/2"
  | "K/3"
  | "K/I/0"
  | "K/I/1"
  | "K/I/2"
  | "K/I/3";

export type TerCategory = "A" | "B" | "C";

export interface TerCategoryTier {
  /** Batas atas bruto bulanan (rupiah integer); null = tanpa batas. */
  maxBruto: number | null;
  /** Tarif efektif dalam basis poin (25 = 0,25%, 3400 = 34%). */
  rateBps: number;
}

export interface TerBracket {
  /** Batas atas bruto bulanan (rupiah integer); null = tanpa batas. */
  maxBruto: number | null;
  /** Tarif per status karyawan, dalam bps (50 = 0,5%). */
  ratesBps: Record<TerStatus, number>;
}

/**
 * Pengelompokan status PTKP ke Kategori TER Bulanan (PP 58/2023 Pasal 2 & Lampiran):
 * - Kategori A: TK/0, TK/1, K/0 (PTKP Rp54jt – Rp58,5jt)
 * - Kategori B: TK/2, TK/3, K/1, K/2 (PTKP Rp63jt – Rp67,5jt)
 * - Kategori C: K/3 (PTKP Rp72jt), serta K/I/0..K/I/3 (gabungan penghasilan istri,
 *   PTKP >= Rp112,5jt; dipetakan ke Kategori C sebagai batas pemotongan bulanan terendah).
 */
export const TER_CATEGORY_BY_STATUS: Record<TerStatus, TerCategory> = {
  "TK/0": "A",
  "TK/1": "A",
  "K/0": "A",
  "TK/2": "B",
  "TK/3": "B",
  "K/1": "B",
  "K/2": "B",
  "K/3": "C",
  "K/I/0": "C",
  "K/I/1": "C",
  "K/I/2": "C",
  "K/I/3": "C",
};

export function terCategoryForStatus(status: TerStatus): TerCategory {
  return TER_CATEGORY_BY_STATUS[status];
}

// Lampiran PP 58/2023 — TER Bulanan Kategori A (44 lapisan, 0% – 34%).
export const TER_BULANAN_A: readonly TerCategoryTier[] = [
  { maxBruto: 5_400_000, rateBps: 0 },
  { maxBruto: 5_650_000, rateBps: 25 },
  { maxBruto: 5_950_000, rateBps: 50 },
  { maxBruto: 6_300_000, rateBps: 75 },
  { maxBruto: 6_750_000, rateBps: 100 },
  { maxBruto: 7_500_000, rateBps: 125 },
  { maxBruto: 8_550_000, rateBps: 150 },
  { maxBruto: 9_650_000, rateBps: 175 },
  { maxBruto: 10_050_000, rateBps: 200 },
  { maxBruto: 10_350_000, rateBps: 225 },
  { maxBruto: 10_700_000, rateBps: 250 },
  { maxBruto: 11_050_000, rateBps: 300 },
  { maxBruto: 11_600_000, rateBps: 350 },
  { maxBruto: 12_500_000, rateBps: 400 },
  { maxBruto: 13_750_000, rateBps: 500 },
  { maxBruto: 15_100_000, rateBps: 600 },
  { maxBruto: 16_950_000, rateBps: 700 },
  { maxBruto: 19_750_000, rateBps: 800 },
  { maxBruto: 24_150_000, rateBps: 900 },
  { maxBruto: 26_450_000, rateBps: 1000 },
  { maxBruto: 28_000_000, rateBps: 1100 },
  { maxBruto: 30_050_000, rateBps: 1200 },
  { maxBruto: 32_400_000, rateBps: 1300 },
  { maxBruto: 35_400_000, rateBps: 1400 },
  { maxBruto: 39_100_000, rateBps: 1500 },
  { maxBruto: 43_850_000, rateBps: 1600 },
  { maxBruto: 47_800_000, rateBps: 1700 },
  { maxBruto: 51_400_000, rateBps: 1800 },
  { maxBruto: 56_300_000, rateBps: 1900 },
  { maxBruto: 62_200_000, rateBps: 2000 },
  { maxBruto: 68_600_000, rateBps: 2100 },
  { maxBruto: 77_500_000, rateBps: 2200 },
  { maxBruto: 89_000_000, rateBps: 2300 },
  { maxBruto: 103_000_000, rateBps: 2400 },
  { maxBruto: 125_000_000, rateBps: 2500 },
  { maxBruto: 157_000_000, rateBps: 2600 },
  { maxBruto: 206_000_000, rateBps: 2700 },
  { maxBruto: 337_000_000, rateBps: 2800 },
  { maxBruto: 454_000_000, rateBps: 2900 },
  { maxBruto: 550_000_000, rateBps: 3000 },
  { maxBruto: 695_000_000, rateBps: 3100 },
  { maxBruto: 910_000_000, rateBps: 3200 },
  { maxBruto: 1_400_000_000, rateBps: 3300 },
  { maxBruto: null, rateBps: 3400 },
];

// Lampiran PP 58/2023 — TER Bulanan Kategori B (40 lapisan, 0% – 34%).
export const TER_BULANAN_B: readonly TerCategoryTier[] = [
  { maxBruto: 6_200_000, rateBps: 0 },
  { maxBruto: 6_500_000, rateBps: 25 },
  { maxBruto: 6_850_000, rateBps: 50 },
  { maxBruto: 7_300_000, rateBps: 75 },
  { maxBruto: 9_200_000, rateBps: 100 },
  { maxBruto: 10_750_000, rateBps: 150 },
  { maxBruto: 11_250_000, rateBps: 200 },
  { maxBruto: 11_600_000, rateBps: 250 },
  { maxBruto: 12_600_000, rateBps: 300 },
  { maxBruto: 13_600_000, rateBps: 400 },
  { maxBruto: 14_950_000, rateBps: 500 },
  { maxBruto: 16_400_000, rateBps: 600 },
  { maxBruto: 18_450_000, rateBps: 700 },
  { maxBruto: 21_850_000, rateBps: 800 },
  { maxBruto: 26_000_000, rateBps: 900 },
  { maxBruto: 27_700_000, rateBps: 1000 },
  { maxBruto: 29_350_000, rateBps: 1100 },
  { maxBruto: 31_450_000, rateBps: 1200 },
  { maxBruto: 33_950_000, rateBps: 1300 },
  { maxBruto: 37_100_000, rateBps: 1400 },
  { maxBruto: 41_100_000, rateBps: 1500 },
  { maxBruto: 45_800_000, rateBps: 1600 },
  { maxBruto: 49_500_000, rateBps: 1700 },
  { maxBruto: 53_800_000, rateBps: 1800 },
  { maxBruto: 58_500_000, rateBps: 1900 },
  { maxBruto: 64_000_000, rateBps: 2000 },
  { maxBruto: 71_000_000, rateBps: 2100 },
  { maxBruto: 80_000_000, rateBps: 2200 },
  { maxBruto: 93_000_000, rateBps: 2300 },
  { maxBruto: 109_000_000, rateBps: 2400 },
  { maxBruto: 129_000_000, rateBps: 2500 },
  { maxBruto: 163_000_000, rateBps: 2600 },
  { maxBruto: 211_000_000, rateBps: 2700 },
  { maxBruto: 374_000_000, rateBps: 2800 },
  { maxBruto: 459_000_000, rateBps: 2900 },
  { maxBruto: 555_000_000, rateBps: 3000 },
  { maxBruto: 704_000_000, rateBps: 3100 },
  { maxBruto: 957_000_000, rateBps: 3200 },
  { maxBruto: 1_405_000_000, rateBps: 3300 },
  { maxBruto: null, rateBps: 3400 },
];

// Lampiran PP 58/2023 — TER Bulanan Kategori C (41 lapisan, 0% – 34%).
export const TER_BULANAN_C: readonly TerCategoryTier[] = [
  { maxBruto: 6_600_000, rateBps: 0 },
  { maxBruto: 6_950_000, rateBps: 25 },
  { maxBruto: 7_350_000, rateBps: 50 },
  { maxBruto: 7_800_000, rateBps: 75 },
  { maxBruto: 8_850_000, rateBps: 100 },
  { maxBruto: 9_800_000, rateBps: 125 },
  { maxBruto: 10_950_000, rateBps: 150 },
  { maxBruto: 11_200_000, rateBps: 175 },
  { maxBruto: 12_050_000, rateBps: 200 },
  { maxBruto: 12_950_000, rateBps: 300 },
  { maxBruto: 14_150_000, rateBps: 400 },
  { maxBruto: 15_550_000, rateBps: 500 },
  { maxBruto: 17_050_000, rateBps: 600 },
  { maxBruto: 19_500_000, rateBps: 700 },
  { maxBruto: 22_700_000, rateBps: 800 },
  { maxBruto: 26_600_000, rateBps: 900 },
  { maxBruto: 28_100_000, rateBps: 1000 },
  { maxBruto: 30_100_000, rateBps: 1100 },
  { maxBruto: 32_600_000, rateBps: 1200 },
  { maxBruto: 35_400_000, rateBps: 1300 },
  { maxBruto: 38_900_000, rateBps: 1400 },
  { maxBruto: 43_000_000, rateBps: 1500 },
  { maxBruto: 47_400_000, rateBps: 1600 },
  { maxBruto: 51_200_000, rateBps: 1700 },
  { maxBruto: 55_800_000, rateBps: 1800 },
  { maxBruto: 60_400_000, rateBps: 1900 },
  { maxBruto: 66_700_000, rateBps: 2000 },
  { maxBruto: 74_500_000, rateBps: 2100 },
  { maxBruto: 83_200_000, rateBps: 2200 },
  { maxBruto: 95_600_000, rateBps: 2300 },
  { maxBruto: 110_000_000, rateBps: 2400 },
  { maxBruto: 134_000_000, rateBps: 2500 },
  { maxBruto: 169_000_000, rateBps: 2600 },
  { maxBruto: 221_000_000, rateBps: 2700 },
  { maxBruto: 390_000_000, rateBps: 2800 },
  { maxBruto: 463_000_000, rateBps: 2900 },
  { maxBruto: 561_000_000, rateBps: 3000 },
  { maxBruto: 709_000_000, rateBps: 3100 },
  { maxBruto: 965_000_000, rateBps: 3200 },
  { maxBruto: 1_419_000_000, rateBps: 3300 },
  { maxBruto: null, rateBps: 3400 },
];

function lookupTierRate(
  tiers: readonly TerCategoryTier[],
  bruto: number,
): number {
  const tier = tiers.find((t) => t.maxBruto === null || bruto <= t.maxBruto);
  if (!tier) {
    throw new Error("Tabel kategori TER tidak lengkap.");
  }
  return tier.rateBps;
}

const ALL_STATUSES: readonly TerStatus[] = [
  "TK/0",
  "TK/1",
  "TK/2",
  "TK/3",
  "K/0",
  "K/1",
  "K/2",
  "K/3",
  "K/I/0",
  "K/I/1",
  "K/I/2",
  "K/I/3",
];

function buildUnifiedTerBulanan(): TerBracket[] {
  const cutoffs = new Set<number>();
  for (const t of [...TER_BULANAN_A, ...TER_BULANAN_B, ...TER_BULANAN_C]) {
    if (t.maxBruto !== null) cutoffs.add(t.maxBruto);
  }
  const sorted = [...cutoffs].sort((a, b) => a - b);
  const brackets: TerBracket[] = [];
  for (const maxBruto of sorted) {
    const rateA = lookupTierRate(TER_BULANAN_A, maxBruto);
    const rateB = lookupTierRate(TER_BULANAN_B, maxBruto);
    const rateC = lookupTierRate(TER_BULANAN_C, maxBruto);
    const byCat: Record<TerCategory, number> = { A: rateA, B: rateB, C: rateC };
    const ratesBps = {} as Record<TerStatus, number>;
    for (const s of ALL_STATUSES) {
      ratesBps[s] = byCat[TER_CATEGORY_BY_STATUS[s]];
    }
    brackets.push({ maxBruto, ratesBps });
  }
  const topRates = {} as Record<TerStatus, number>;
  for (const s of ALL_STATUSES) {
    topRates[s] = 3400;
  }
  brackets.push({ maxBruto: null, ratesBps: topRates });
  return brackets;
}

// Pasal 15–16 PMK 168/2023 & Lampiran PP 58/2023 — TER bulanan gabungan
// (Kategori A/B/C) untuk Pegawai Tetap (gaji pokok, tunjangan, lembur,
// BPJS Kesehatan pemberi kerja, serta THR/bonus pada bulan diterima).
export const TER_BULANAN: TerBracket[] = buildUnifiedTerBulanan();

function uniformRates(rateBps: number): Record<TerStatus, number> {
  const out = {} as Record<TerStatus, number>;
  for (const s of ALL_STATUSES) out[s] = rateBps;
  return out;
}

// PP 58/2023 Pasal 2(2) — TER harian untuk Pegawai Tidak Tetap (harian lepas):
// <= Rp450.000/hari = 0%; > Rp450.000 s.d. Rp2.500.000/hari = 0,5%.
// (Untuk Pegawai Tetap penerima THR, gunakan TER_BULANAN atas bruto gabungan.)
export const TER_HARIAN: TerBracket[] = [
  { maxBruto: 450_000, ratesBps: uniformRates(0) },
  { maxBruto: 2_500_000, ratesBps: uniformRates(50) },
  { maxBruto: null, ratesBps: uniformRates(250) },
];

/** Cari tarif TER (bps) untuk bruto + status. Melempar bila bruto tidak valid. */
export function terRateBps(
  table: TerBracket[],
  bruto: number,
  status: TerStatus,
): number {
  if (!Number.isInteger(bruto) || bruto < 0) {
    throw new Error("Bruto harus integer >= 0.");
  }
  const bracket = table.find((b) => b.maxBruto === null || bruto <= b.maxBruto);
  if (!bracket)
    throw new Error(
      "Tabel TER tidak lengkap: tidak ada bracket untuk bruto ini.",
    );
  return bracket.ratesBps[status];
}

// BPJS Kesehatan (PP 86/2015 jo. PP 37/2021) — penerima upah umum: 4% + 1%.
// Batas upah perhitungan kelas Rp12.000.000 (kelas 1).
export const BPJS_KESEHATAN = {
  /** Batas upah untuk perhitungan kontribusi kelas (kelas 1 = upah > Rp12.000.000). */
  wageCapClass1: 12_000_000,
  categories: {
    /** Pegawai penerima upah umum. */
    penerimaUpahUmum: { employerBps: 400, employeeBps: 100 },
    /** PNS/TNI/Polri/BUMD/BUMN. */
    pnsTniPolri: { employerBps: 200, employeeBps: 100 },
    /** Bukan penerima upah (biaya sendiri). */
    bukanPenerimaUpah: { employerBps: 0, employeeBps: 200 },
  } as const,
};

// BPJS Ketenagakerjaan (PP 86/2013 jo. PP 45/2015 & PP 46/2015).
// H19: JHT, JKK, dan JKM TIDAK memiliki batas atas upah; HANYA JP (Jaminan
// Pensiun) yang memiliki batas atas upah (PP 45/2015, diperbarui tiap tahun).
export const BPJS_TK = {
  /** Batas atas upah bulanan Jaminan Pensiun (JP): Rp10.547.400 (efektif Maret 2025). */
  wageCapJp: 10_547_400,
  /** @deprecated Alias historis untuk wageCapJp; JHT tidak dibatasi batas upah. */
  wageCapJhtJp: 10_547_400,
  jht: { employerBps: 370, employeeBps: 200 },
  jp: { employerBps: 200, employeeBps: 100 },
  /** JKM: 0,3% ditanggung pemberi kerja, tanpa batas upah. */
  jkm: { employerBps: 30 },
  /**
   * JKK: matriks kelas risiko (Permenaker No. 05/MEN/1996), ditanggung pemberi kerja,
   * tanpa batas upah. ponytail: tugas awal menyebut 3 kelas (0,24–1,74%); regulasi
   * memuat 5 kelas — kelas I–V dimuat lengkap.
   */
  jkkClassBps: { I: 24, II: 54, III: 96, IV: 126, V: 174 } as Record<
    string,
    number
  >,
} as const;

// Upah lembur — UU 13/2003 Pasal 78(2) + PP 35/2021.
// Upah/jam = 1/173 x upah bulanan (173 = 25 hari x 7 jam + 1/12 x 52 libur resmi).
export const OVERTIME = {
  hourlyWageDivisor: 173,
  /** Hari kerja biasa: jam ke-1 = 1,5x; jam ke-2 dst = 2x. */
  weekdayHourBps(hour: number): number {
    return hour === 1 ? 150 : 200;
  },
  /**
   * Hari libur/hari istirahat: jam 1–8 = 2x; jam 9–12 = 3x; jam 13+ = 4x.
   * ponytail: pola 5-hari-kerja resminya berbeda (jam 9 = 3x, jam 10–12 = 4x per
   * Kepmenaker 102/2004); tabel 6-hari ini mengikuti angka yang ditetapkan tugas.
   */
  restDayHourBps(hour: number): number {
    if (hour < 1) throw new Error("Jam lembur harus >= 1.");
    if (hour <= 8) return 200;
    if (hour <= 12) return 300;
    return 400;
  },
} as const;
