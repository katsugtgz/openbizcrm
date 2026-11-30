/**
 * Seed finance lanjutan: modal awal, perolehan aset tetap + depresiasi,
 * pendapatan periode lalu, anggaran, dan beban operasional.
 * Definisi (pure, tanpa DB) dipisah dari penulisannya supaya matematika
 * penyusutan, keseimbangan jurnal, dan format periode bisa diuji tanpa
 * Postgres (seed-finance.test.ts). Dipanggil dari seed.ts di dalam transaksi
 * seed yang sama. Idempoten: rerun tidak menambah baris maupun duplikat.
 */

import { and, eq, sql } from "drizzle-orm";
import type { db } from "@/db";
import {
  accounts,
  budgets,
  fixedAssets,
  journalEntries,
  journalLines,
  type JournalEntry,
} from "@/db/schema";
import type { JournalLineInput } from "@/lib/accounting/engine";
import { monthlyDepreciation } from "@/lib/assets/service";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Akun tambahan; disisipkan onConflictDoNothing di atas CoA dasar seed. */
export const SEED_FINANCE_COA = [
  { code: "1-2000", name: "Aset Tetap", type: "asset" },
  { code: "1-2100", name: "Akumulasi Penyusutan", type: "asset" },
  { code: "5-2100", name: "Beban Pemasaran", type: "expense" },
  { code: "5-3000", name: "Beban Penyusutan", type: "expense" },
] as const;

/** "YYYY-MM" bulan kalender UTC dari epoch ms (basis sama dengan seed.ts). */
export function monthOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

export interface SeedBudget {
  /** "YYYY-MM" — bulan berjalan saat seed dijalankan. */
  period: string;
  /** Kode akun beban. */
  code: string;
  amount: number;
}

const BUDGET_AMOUNTS = [
  { code: "5-1000", amount: 30_000_000 },
  { code: "5-2000", amount: 10_000_000 },
  { code: "5-2100", amount: 7_500_000 },
  { code: "5-3000", amount: 2_500_000 },
];

/**
 * Anggaran satu periode (bulan berjalan) untuk empat akun beban. Rerun di
 * bulan lain menambah 4 baris untuk bulan itu; rerun di bulan yang sama
 * tidak menambah apa pun (onConflictDoNothing).
 */
export function buildSeedBudgets(seedNow: number): SeedBudget[] {
  const period = monthOf(seedNow);
  return BUDGET_AMOUNTS.map((b) => ({ period, ...b }));
}

/** Jurnal posted seimbang; baris memakai kode akun (id dipetakan saat seed). */
export interface SeedEntry {
  /** "YYYY-MM-DD" */
  date: string;
  description: string;
  source: JournalEntry["source"];
  paymentMethod?: JournalEntry["paymentMethod"];
  lines: JournalLineInput[];
}

export interface SeedAsset {
  name: string;
  cost: number;
  salvageValue: number;
  usefulLifeMonths: number;
  /** "YYYY-MM-DD" — tanggal 1 bulan perolehan. */
  acquiredDate: string;
  totalDepreciated: number;
  /** "YYYY-MM" — periode terakhir yang sudah disusutkan (bulan lalu). */
  lastDepreciatedPeriod: string;
  /** Jurnal perolehan aset pada tanggal perolehan. */
  acquisitionEntry: SeedEntry;
  /** Jurnal depresiasi kumulatif s/d lastDepreciatedPeriod. */
  entry: SeedEntry;
}

const DEPRECIATION_EXPENSE_CODE = "5-3000";
const ACCUMULATED_DEPRECIATION_CODE = "1-2100";

const ASSET_SPECS = [
  {
    name: "MacBook Pro Tim Engineering",
    cost: 36_000_000,
    salvageValue: 0,
    usefulLifeMonths: 36,
    acquiredMonthsAgo: 4,
    monthsDepreciated: 3,
  },
  {
    name: "Server Rack Kantor Pusat",
    cost: 60_000_000,
    salvageValue: 6_000_000,
    usefulLifeMonths: 60,
    acquiredMonthsAgo: 6,
    monthsDepreciated: 5,
  },
  {
    name: "AC Split Ruang Meeting",
    cost: 12_000_000,
    salvageValue: 0,
    usefulLifeMonths: 48,
    acquiredMonthsAgo: 3,
    monthsDepreciated: 2,
  },
];

/** "2026-11" + (-4) -> "2026-07" (kalender murni, tanpa tanggal). */
function shiftMonth(period: string, n: number): string {
  const [y, m] = period.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** "2026-10" -> "2026-10-31": hari terakhir bulan periode (UTC). */
function lastDayOfMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Tiga aset aktif yang sudah berjalan penyusutannya, beserta jurnal perolehan
 * dan jurnal depresiasi kumulatifnya.
 *
 * Bulan perolehan tidak dihitung: perolehan N bulan lalu -> N-1 bulan
 * tersusutkan s/d bulan lalu. runMonthlyDepreciation menghitung bulan
 * perolehan, jadi total seed satu bulan lebih kecil dari yang akan dihitung
 * service — tidak merusak apa pun: lastDepreciatedPeriod tetap bulan lalu,
 * run berikutnya menambah tepat satu bulan, dan sisa pembulatan tertangkap
 * di bulan terakhir umur ekonomis.
 */
export function buildSeedAssets(seedNow: number): SeedAsset[] {
  const thisMonth = monthOf(seedNow);
  const lastPeriod = shiftMonth(thisMonth, -1);
  return ASSET_SPECS.map((s) => {
    const acquiredDate = `${shiftMonth(thisMonth, -s.acquiredMonthsAgo)}-01`;
    const totalDepreciated = monthlyDepreciation(s) * s.monthsDepreciated;
    return {
      name: s.name,
      cost: s.cost,
      salvageValue: s.salvageValue,
      usefulLifeMonths: s.usefulLifeMonths,
      acquiredDate,
      totalDepreciated,
      lastDepreciatedPeriod: lastPeriod,
      acquisitionEntry: {
        date: acquiredDate,
        description: `Perolehan ${s.name} (seed)`,
        source: "manual",
        paymentMethod: "transfer",
        lines: [
          { accountCode: "1-2000", debit: s.cost, credit: 0 },
          { accountCode: "1-1100", debit: 0, credit: s.cost },
        ],
      },
      entry: {
        date: lastDayOfMonth(lastPeriod),
        description: `Penyusutan ${s.name} (seed)`,
        source: "depreciation",
        lines: [
          {
            accountCode: DEPRECIATION_EXPENSE_CODE,
            debit: totalDepreciated,
            credit: 0,
          },
          {
            accountCode: ACCUMULATED_DEPRECIATION_CODE,
            debit: 0,
            credit: totalDepreciated,
          },
        ],
      },
    };
  });
}

/** Modal awal disetor ke Bank BCA sebelum perolehan aset pertama. */
export function buildSeedOpeningCapital(seedNow: number): SeedEntry {
  const thisMonth = monthOf(seedNow);
  return {
    date: `${shiftMonth(thisMonth, -7)}-01`,
    description: "Setoran modal awal perusahaan (seed)",
    source: "manual",
    paymentMethod: "transfer",
    lines: [
      { accountCode: "1-1100", debit: 250_000_000, credit: 0 },
      { accountCode: "3-1000", debit: 0, credit: 250_000_000 },
    ],
  };
}

/** Pendapatan jasa bulan lalu (di luar MTD bulan berjalan), menjaga laba bersih kumulatif positif. */
export function buildSeedPriorRevenue(seedNow: number): SeedEntry {
  const lastPeriod = shiftMonth(monthOf(seedNow), -1);
  return {
    date: lastDayOfMonth(lastPeriod),
    description: "Pendapatan jasa implementasi periode sebelumnya (seed)",
    source: "manual",
    paymentMethod: "transfer",
    lines: [
      { accountCode: "1-1100", debit: 20_000_000, credit: 0 },
      { accountCode: "4-1000", debit: 0, credit: 20_000_000 },
    ],
  };
}

/** Beban operasional dibayar kas pada bulan anggaran, supaya kolom Aktual terisi. */
export function buildSeedOperatingExpense(seedNow: number): SeedEntry {
  return {
    date: new Date(seedNow).toISOString().slice(0, 10),
    description: "Beban operasional kantor bulan berjalan (seed)",
    source: "manual",
    paymentMethod: "cash",
    lines: [
      { accountCode: "5-2000", debit: 3_200_000, credit: 0 },
      { accountCode: "1-1000", debit: 0, credit: 3_200_000 },
    ],
  };
}

/**
 * Sisipkan jurnal posted + barisnya bila belum ada. Guard (org, source,
 * description) dicek DULU, baru nomor entri dialokasikan (max+1) — pola
 * service.ts; entri yang dilewati tidak pernah mengambil nomor.
 */
async function insertPostedEntryIfMissing(
  tx: Tx,
  {
    orgId,
    ownerId,
    seedNow,
    entry,
    accountId,
  }: {
    orgId: string;
    ownerId: string;
    seedNow: number;
    entry: SeedEntry;
    accountId: (code: string) => string;
  },
): Promise<void> {
  const [existing] = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.orgId, orgId),
        eq(journalEntries.source, entry.source),
        eq(journalEntries.description, entry.description),
      ),
    )
    .limit(1);
  if (existing) return;
  const [{ nextNum }] = await tx
    .select({
      nextNum: sql<number>`coalesce(max(${journalEntries.entryNumber}), 0) + 1`,
    })
    .from(journalEntries)
    .where(eq(journalEntries.orgId, orgId));
  const [row] = await tx
    .insert(journalEntries)
    .values({
      orgId,
      entryNumber: nextNum,
      date: entry.date,
      description: entry.description,
      status: "posted",
      source: entry.source,
      paymentMethod: entry.paymentMethod,
      createdBy: ownerId,
      postedAt: new Date(seedNow),
    })
    .returning();
  await tx.insert(journalLines).values(
    entry.lines.map((l) => ({
      orgId,
      entryId: row.id,
      accountId: accountId(l.accountCode),
      debit: l.debit,
      credit: l.credit,
    })),
  );
  console.log(`+ journal entry #${nextNum} ${entry.description}`);
}

/**
 * Tulis seluruh definisi di atas ke DB di dalam transaksi seed (pemanggil
 * memegang advisory lock seed, jadi cek-lalu-sisipkan aman dari race).
 * Idempoten: akun + anggaran memakai onConflictDoNothing pada unique
 * constraint; aset dicek per (org, nama); jurnal per (org, source,
 * description). Bergantung pada akun dasar blok CoA di seed.ts.
 */
export async function seedFinanceAssetsAndBudgets(
  tx: Tx,
  {
    orgId,
    ownerId,
    seedNow,
  }: { orgId: string; ownerId: string; seedNow: number },
): Promise<void> {
  for (const a of SEED_FINANCE_COA) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
    await tx
      .insert(accounts)
      .values({ orgId, ...a })
      .onConflictDoNothing({ target: [accounts.orgId, accounts.code] });
    console.log(`+ account ${a.code} ${a.name}`);
  }
  const accountRows = await tx
    .select({ id: accounts.id, code: accounts.code })
    .from(accounts)
    .where(eq(accounts.orgId, orgId));
  const idByCode = new Map(accountRows.map((a) => [a.code, a.id]));
  const accountId = (code: string): string => {
    const id = idByCode.get(code);
    if (!id) {
      throw new Error(
        `Akun ${code} belum ada — jalankan blok CoA dasar seed lebih dulu.`,
      );
    }
    return id;
  };

  await insertPostedEntryIfMissing(tx, {
    orgId,
    ownerId,
    seedNow,
    entry: buildSeedOpeningCapital(seedNow),
    accountId,
  });

  for (const asset of buildSeedAssets(seedNow)) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- cek-lalu-sisip per aset di satu transaksi seed: urutan dijaga
    const [existing] = await tx
      .select({ id: fixedAssets.id })
      .from(fixedAssets)
      .where(
        and(eq(fixedAssets.orgId, orgId), eq(fixedAssets.name, asset.name)),
      )
      .limit(1);
    if (!existing) {
      await tx.insert(fixedAssets).values({
        orgId,
        name: asset.name,
        cost: asset.cost,
        salvageValue: asset.salvageValue,
        usefulLifeMonths: asset.usefulLifeMonths,
        acquiredDate: asset.acquiredDate,
        totalDepreciated: asset.totalDepreciated,
        lastDepreciatedPeriod: asset.lastDepreciatedPeriod,
        depreciationExpenseAccountId: accountId(DEPRECIATION_EXPENSE_CODE),
        accumulatedDepreciationAccountId: accountId(
          ACCUMULATED_DEPRECIATION_CODE,
        ),
        createdBy: ownerId,
      });
      console.log(`+ fixed asset ${asset.name}`);
    }
    await insertPostedEntryIfMissing(tx, {
      orgId,
      ownerId,
      seedNow,
      entry: asset.acquisitionEntry,
      accountId,
    });
    await insertPostedEntryIfMissing(tx, {
      orgId,
      ownerId,
      seedNow,
      entry: asset.entry,
      accountId,
    });
  }

  await insertPostedEntryIfMissing(tx, {
    orgId,
    ownerId,
    seedNow,
    entry: buildSeedPriorRevenue(seedNow),
    accountId,
  });

  const budgetRows = buildSeedBudgets(seedNow);
  await tx
    .insert(budgets)
    .values(
      budgetRows.map((b) => ({
        orgId,
        accountId: accountId(b.code),
        period: b.period,
        amount: b.amount,
        createdBy: ownerId,
      })),
    )
    .onConflictDoNothing({
      target: [budgets.orgId, budgets.accountId, budgets.period],
    });
  for (const b of budgetRows) {
    console.log(
      `+ budget ${b.period} ${b.code} Rp${b.amount.toLocaleString("id-ID")}`,
    );
  }

  await insertPostedEntryIfMissing(tx, {
    orgId,
    ownerId,
    seedNow,
    entry: buildSeedOperatingExpense(seedNow),
    accountId,
  });
}
