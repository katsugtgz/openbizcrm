import { and, asc, eq, inArray } from "drizzle-orm";
import { db, type DbExecutor, type DbTx } from "@/db";
import { accounts, fixedAssets, type FixedAsset } from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { assertSafeAmount } from "@/lib/money";
import { assertISODate, sumExact } from "@/lib/accounting/engine";
import {
  acquireAccountingLock,
  assertPeriodOpen,
  assertPeriodRangeOpen,
  postJournalEntry,
} from "@/lib/accounting/service";

export class AssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssetError";
  }
}

/** "YYYY-MM" dari tanggal ISO. */
function periodOf(dateISO: string): string {
  return dateISO.slice(0, 7);
}

/**
 * Muat akun milik org lalu wajibkan tipenya: akun beban penyusutan harus
 * "expense", akun akumulasi penyusutan harus "asset", dan keduanya harus
 * akun berbeda. Mencegah posting depresiasi terklasifikasi salah.
 */
async function requireDepreciationAccounts(
  orgId: string,
  expenseAccountId: string,
  accumulatedAccountId: string,
  exec: DbExecutor = db,
): Promise<void> {
  if (expenseAccountId === accumulatedAccountId) {
    throw new AssetError(
      "Akun beban penyusutan dan akun akumulasi penyusutan harus berbeda.",
    );
  }
  const rows = await exec
    .select({ id: accounts.id, type: accounts.type })
    .from(accounts)
    .where(
      and(
        eq(accounts.orgId, orgId),
        inArray(accounts.id, [expenseAccountId, accumulatedAccountId]),
      ),
    );
  const byId = new Map(rows.map((r) => [r.id, r.type]));
  if (!byId.has(expenseAccountId) || !byId.has(accumulatedAccountId)) {
    throw new NotFoundError("Akun tidak ditemukan.");
  }
  if (byId.get(expenseAccountId) !== "expense") {
    throw new AssetError("Akun beban penyusutan harus bertipe expense.");
  }
  if (byId.get(accumulatedAccountId) !== "asset") {
    throw new AssetError("Akun akumulasi penyusutan harus bertipe asset.");
  }
}

export interface AddAssetInput {
  name: string;
  cost: number;
  salvageValue?: number;
  usefulLifeMonths: number;
  acquiredDate: string; // "YYYY-MM-DD"
  depreciationExpenseAccountId: string;
  accumulatedDepreciationAccountId: string;
}

/** Tambah aset tetap. Akun depresiasi wajib milik org + tipe benar. */
export async function addAsset(
  userId: string,
  orgId: string,
  input: AddAssetInput,
): Promise<FixedAsset> {
  await requireOrgRole(userId, orgId, "admin"); // struktur keuangan
  if (!input.name.trim()) {
    throw new AssetError("Nama aset wajib diisi.");
  }
  assertSafeAmount(input.cost, "Harga perolehan");
  const salvageValue = input.salvageValue ?? 0;
  assertSafeAmount(salvageValue, "Nilai sisa");
  if (salvageValue > input.cost) {
    throw new AssetError("Nilai sisa tidak boleh melebihi harga perolehan.");
  }
  if (!Number.isInteger(input.usefulLifeMonths) || input.usefulLifeMonths < 1) {
    throw new AssetError("Umur ekonomis minimal 1 bulan.");
  }
  if (input.cost === salvageValue) {
    throw new AssetError("Nilai penyusutan tidak boleh 0 (cost == salvage).");
  }
  assertISODate(input.acquiredDate, "Tanggal perolehan");
  await requireDepreciationAccounts(
    orgId,
    input.depreciationExpenseAccountId,
    input.accumulatedDepreciationAccountId,
  );
  const [row] = await db
    .insert(fixedAssets)
    .values({
      orgId,
      name: input.name,
      cost: input.cost,
      salvageValue,
      usefulLifeMonths: input.usefulLifeMonths,
      acquiredDate: input.acquiredDate,
      depreciationExpenseAccountId: input.depreciationExpenseAccountId,
      accumulatedDepreciationAccountId: input.accumulatedDepreciationAccountId,
      createdBy: userId,
    })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "asset.create",
    entity: "fixed_asset",
    entityId: row.id,
    metadata: { name: row.name, cost: row.cost, life: row.usefulLifeMonths },
  });
  return row;
}

/** Depresiasi bulanan: floor((cost - salvage) / life). */
export function monthlyDepreciation(asset: {
  cost: number;
  salvageValue: number;
  usefulLifeMonths: number;
}): number {
  return Math.floor((asset.cost - asset.salvageValue) / asset.usefulLifeMonths);
}

/** "2026-03" -> "2026-03-31": hari kalender terakhir bulan periode. */
function lastDayOfMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Jalankan depresiasi bulanan untuk semua aset active sampai periodEnd
 * "YYYY-MM" (inklusif). Advisory lock per org ("acct:<orgId>") diambil di
 * awal transaksi SEBELUM aset dibaca, jadi snapshot selalu terkunci — run
 * konkuren serial, first-caller-wins per bulan.
 *
 * Expected-state conditional UPDATE dijalankan SEBELUM posting jurnal,
 * sehingga skip akibat state berubah tidak pernah menulis entri jurnal yatim.
 */
export async function runMonthlyDepreciation(
  userId: string,
  orgId: string,
  periodEnd: string, // "YYYY-MM"
): Promise<{ processed: number; totalAmount: number; skipped: number }> {
  await requireOrgRole(userId, orgId, "member");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodEnd)) {
    throw new AssetError("Format periode harus YYYY-MM.");
  }

  let processed = 0;
  let totalAmount = 0;
  let skipped = 0;

  await db.transaction(async (tx) => {
    // Lock dulu, baca sesudahnya — snapshot tidak bisa basi.
    await acquireAccountingLock(tx, orgId);
    const assetRows = await tx
      .select()
      .from(fixedAssets)
      .where(
        and(eq(fixedAssets.orgId, orgId), eq(fixedAssets.status, "active")),
      )
      .orderBy(asc(fixedAssets.acquiredDate))
      .for("update");

    for (const asset of assetRows) {
      if (asset.lastDepreciatedPeriod === periodEnd) {
        skipped += 1; // sudah didepresiasikan sampai periodEnd — idempoten
        continue;
      }
      // Bulan berjalan: bulan perolehan dihitung (aset dipakai bulan itu);
      // run berikutnya mulai bulan SETELAH last_depreciated_period.
      const startPeriod =
        asset.lastDepreciatedPeriod ??
        minusOneMonth(periodOf(asset.acquiredDate));
      if (periodEnd <= startPeriod) {
        skipped += 1;
        continue;
      }

      // Periode fiskal: bulan mana pun dalam rentang yang ditutup = blokir.
      const monthsToRun = monthsBetweenExclusive(startPeriod, periodEnd);
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi dengan advisory lock: urutan update aset dan nomor jurnal wajib serial
      await assertPeriodRangeOpen(tx, orgId, startPeriod, periodEnd);

      // Jumlah: floor per bulan kali bulan berjalan; saat periodEnd mencapai
      // (atau melewati) bulan terakhir umur ekonomis, posting seluruh sisa —
      // menutup kasus base < life (monthly 0) dan sisa pembulatan sekaligus.
      const depreciable = asset.cost - asset.salvageValue;
      const monthly = monthlyDepreciation(asset);
      const finalPeriod = addMonths(
        minusOneMonth(periodOf(asset.acquiredDate)),
        asset.usefulLifeMonths,
      );
      const isFinalPeriod = periodEnd >= finalPeriod;
      const amount = isFinalPeriod
        ? depreciable - asset.totalDepreciated // catch-up bulan terakhir
        : monthly * Math.min(monthsToRun, Math.max(0, asset.usefulLifeMonths));
      if (amount <= 0) {
        skipped += 1; // fully depreciated / tidak ada kenaikan bulan ini
        continue;
      }

      const newTotal = sumExact([asset.totalDepreciated, amount]);
      // Expected-state: jalankan UPDATE kondisional DULU sebelum menulis
      // jurnal agar baris yang berubah tidak meninggalkan jurnal yatim.
      const [updated] = await tx
        .update(fixedAssets)
        .set({
          totalDepreciated: newTotal,
          lastDepreciatedPeriod: periodEnd,
        })
        .where(
          and(
            eq(fixedAssets.id, asset.id),
            eq(fixedAssets.orgId, orgId),
            eq(fixedAssets.status, "active"),
            eq(fixedAssets.totalDepreciated, asset.totalDepreciated),
          ),
        )
        .returning();
      if (!updated) {
        skipped += 1;
        continue;
      }

      await postJournalEntry(tx, orgId, userId, {
        date: lastDayOfMonth(periodEnd),
        description: `Penyusutan ${asset.name}`,
        source: "depreciation",
        lines: [
          {
            accountId: asset.depreciationExpenseAccountId,
            debit: amount,
            credit: 0,
          },
          {
            accountId: asset.accumulatedDepreciationAccountId,
            debit: 0,
            credit: amount,
          },
        ],
      });
      processed += 1;
      totalAmount = sumExact([totalAmount, amount]);
    }
  });

  if (processed > 0) {
    await recordAudit({
      orgId,
      userId,
      action: "asset.depreciation.run",
      entity: "fixed_asset",
      entityId: periodEnd,
      metadata: { processed, totalAmount, skipped },
    });
  }
  return { processed, totalAmount, skipped };
}

/** Jumlah bulan (integer >= 1) dari period a (eksklusif) sampai b (inklusif). */
export function monthsBetweenExclusive(a: string, b: string): number {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return (by - ay) * 12 + (bm - am);
}

/** "2025-12" + 24 -> "2027-12". */
function addMonths(period: string, n: number): string {
  const [y, m] = period.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${String(nm).padStart(2, "0")}`;
}

/** "2026-01" -> "2025-12". */
function minusOneMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export interface DisposeInput {
  /** Akun aset tetap (type asset): dikredit sebesar cost. */
  assetAccountId: string;
  /** Akun rugi disposal (type expense): didebit sebesar NBV. */
  lossAccountId: string;
}

/**
 * Akun disposal wajib milik org, ketiganya berbeda, dan tipenya benar
 * (aset=asset, rugi=expense, akumulasi=asset).
 */
async function requireDisposalAccounts(
  exec: DbTx,
  orgId: string,
  accumulatedAccountId: string,
  assetAccountId: string,
  lossAccountId: string,
): Promise<void> {
  if (new Set([accumulatedAccountId, assetAccountId, lossAccountId]).size !== 3) {
    throw new AssetError(
      "Akun aset, akumulasi, dan rugi disposal harus berbeda.",
    );
  }
  const rows = await exec
    .select({ id: accounts.id, type: accounts.type })
    .from(accounts)
    .where(
      and(
        eq(accounts.orgId, orgId),
        inArray(accounts.id, [
          accumulatedAccountId,
          assetAccountId,
          lossAccountId,
        ]),
      ),
    );
  const byId = new Map(rows.map((r) => [r.id, r.type]));
  if (
    !byId.has(accumulatedAccountId) ||
    !byId.has(assetAccountId) ||
    !byId.has(lossAccountId)
  ) {
    throw new NotFoundError("Akun tidak ditemukan.");
  }
  if (byId.get(assetAccountId) !== "asset") {
    throw new AssetError("Akun aset disposal harus bertipe asset.");
  }
  if (byId.get(lossAccountId) !== "expense") {
    throw new AssetError("Akun rugi disposal harus bertipe expense.");
  }
  if (byId.get(accumulatedAccountId) !== "asset") {
    throw new AssetError("Akun akumulasi penyusutan harus bertipe asset.");
  }
}

/**
 * Jual/hilangkan aset: status disposed + jurnal derecognition posted dalam
 * tx yang sama (debit akumulasi + debit rugi NBV vs credit cost) — cost dan
 * akumulasi tak lagi menggantung di buku. Tanpa hasil penjualan (proceeds):
 * NBV penuh menjadi rugi.
 */
export async function dispose(
  userId: string,
  orgId: string,
  assetId: string,
  disposalDate: string,
  input: DisposeInput,
): Promise<FixedAsset> {
  await requireOrgRole(userId, orgId, "admin");
  assertISODate(disposalDate, "Tanggal disposal");
  // Serialisasi dengan run depresiasi (lock sama "acct:<orgId>"): disposal
  // tidak bisa menyelinap di antara baca dan tulis run yang sedang berjalan.
  return db.transaction(async (tx) => {
    await acquireAccountingLock(tx, orgId);
    const [asset] = await tx
      .select()
      .from(fixedAssets)
      .where(
        and(
          eq(fixedAssets.id, assetId),
          eq(fixedAssets.orgId, orgId),
          eq(fixedAssets.status, "active"),
        ),
      )
      .limit(1)
      .for("update");
    if (!asset) throw new NotFoundError("Aset tidak ditemukan / sudah disposed.");
    // Tanggal disposal waras (cubic pr10 assets:418): tak boleh sebelum
    // perolehan, tak boleh mundur ke bulan yang sudah disusutkan.
    if (disposalDate < asset.acquiredDate) {
      throw new AssetError(
        "Tanggal disposal tidak boleh sebelum tanggal perolehan aset.",
      );
    }
    if (
      asset.lastDepreciatedPeriod &&
      disposalDate.slice(0, 7) <= asset.lastDepreciatedPeriod
    ) {
      throw new AssetError(
        `Aset sudah disusutkan sampai ${asset.lastDepreciatedPeriod}; ` +
          "disposal tidak bisa mundur ke periode itu.",
      );
    }
    await requireDisposalAccounts(
      tx,
      orgId,
      asset.accumulatedDepreciationAccountId,
      input.assetAccountId,
      input.lossAccountId,
    );
    await assertPeriodOpen(tx, orgId, disposalDate);

    const [updated] = await tx
      .update(fixedAssets)
      .set({ status: "disposed", disposalDate })
      .where(
        and(
          eq(fixedAssets.id, assetId),
          eq(fixedAssets.orgId, orgId),
          eq(fixedAssets.status, "active"), // expected-state
          eq(fixedAssets.totalDepreciated, asset.totalDepreciated),
        ),
      )
      .returning();
    if (!updated) {
      throw new NotFoundError("Aset tidak ditemukan / sudah disposed.");
    }

    const nbv = asset.cost - asset.totalDepreciated;
    let journalEntryId: string | null = null;
    if (asset.cost > 0) {
      // Baris nol dilewati: CHECK journal_lines_amounts_check menuntut
      // tepat satu sisi positif per baris.
      const lines: { accountId: string; debit: number; credit: number }[] = [];
      if (asset.totalDepreciated > 0) {
        lines.push({
          accountId: asset.accumulatedDepreciationAccountId,
          debit: asset.totalDepreciated,
          credit: 0,
        });
      }
      if (nbv > 0) {
        lines.push({
          accountId: input.lossAccountId,
          debit: nbv,
          credit: 0,
        });
      }
      lines.push({
        accountId: input.assetAccountId,
        debit: 0,
        credit: asset.cost,
      });
      const { entry } = await postJournalEntry(tx, orgId, userId, {
        date: disposalDate,
        description: `Disposal ${asset.name}`,
        source: "manual",
        lines,
      });
      journalEntryId = entry.id;
    }

    // cubic r3 assets:369 — audit ikut tx (in-tx pattern), jangan hilang
    // saat round-2 refactor dispose.
    await recordAudit(
      {
        orgId,
        userId,
        action: "asset.dispose",
        entity: "fixed_asset",
        entityId: assetId,
        metadata: {
          disposalDate,
          name: updated.name,
          nbv,
          journalEntryId,
        },
      },
      tx,
    );
    return updated;
  });
}

export async function listAssets(orgId: string): Promise<FixedAsset[]> {
  return db
    .select()
    .from(fixedAssets)
    .where(eq(fixedAssets.orgId, orgId))
    .orderBy(asc(fixedAssets.acquiredDate));
}
