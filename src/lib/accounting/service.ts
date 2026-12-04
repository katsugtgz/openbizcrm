import { and, asc, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { db, type DbExecutor, type DbTx } from "@/db";
import {
  accounts,
  fiscalPeriods,
  journalEntries,
  journalLines,
  type Account,
  type JournalEntry,
  type JournalLine,
} from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  AccountingError,
  accountBalance,
  assertISODate,
  sumExact,
  trialBalance,
  validateEntry,
  type AccountType,
  type JournalLineInput,
  type TrialBalance,
} from "./engine";

export type AccountRow = Account;

/** Kode akun PPN keluaran (liability), auto-create per org saat dipakai. */
export const PPN_OUT_CODE = "2-2000";

export interface SystemAccountDef {
  code: string;
  name: string;
  type: AccountType;
}

export const PPN_OUT_ACCOUNT: SystemAccountDef = {
  code: PPN_OUT_CODE,
  name: "PPN Keluaran",
  type: "liability",
};

function assertYearMonth(period: string, label = "Periode"): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw new AccountingError(`${label} harus format YYYY-MM (bulan 01-12).`);
  }
  return period;
}

function formatPeriodStart(periodStart: Date | string): string {
  return periodStart instanceof Date
    ? periodStart.toISOString().slice(0, 7)
    : String(periodStart).slice(0, 7);
}

/**
 * Advisory lock per org untuk semua penulis nomor jurnal (`journal_entries.entry_number`).
 * Reentrant di dalam transaksi yang sama — seluruh modul keuangan berbagi lock family ini.
 */
export async function acquireAccountingLock(
  tx: DbTx,
  orgId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`acct:${orgId}`}))`,
  );
}

// ---------------- Accounts ----------------

export async function createAccount(
  userId: string,
  orgId: string,
  input: {
    code: string;
    name: string;
    type: AccountType;
    parentId?: string | null;
  },
): Promise<Account> {
  await requireOrgRole(userId, orgId, "member");
  if (!input.code.trim() || !input.name.trim()) {
    throw new AccountingError("Kode dan nama akun wajib diisi.");
  }
  if (
    !["asset", "liability", "equity", "revenue", "expense"].includes(input.type)
  ) {
    throw new AccountingError("Tipe akun tidak valid.");
  }
  if (input.parentId) {
    const [parent] = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.id, input.parentId), eq(accounts.orgId, orgId)))
      .limit(1);
    if (!parent) throw new NotFoundError("Akun induk tidak ditemukan.");
  }
  const [row] = await db
    .insert(accounts)
    .values({
      orgId,
      code: input.code,
      name: input.name,
      type: input.type,
      parentId: input.parentId ?? null,
    })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "accounting.account.create",
    entity: "account",
    entityId: row.id,
    metadata: { code: row.code, type: row.type },
  });
  return row;
}

export async function listAccounts(orgId: string): Promise<Account[]> {
  return db
    .select()
    .from(accounts)
    .where(eq(accounts.orgId, orgId))
    .orderBy(asc(accounts.code));
}

export async function resolveAccountByCode(
  exec: DbExecutor,
  orgId: string,
  code: string,
): Promise<Account> {
  const [row] = await exec
    .select()
    .from(accounts)
    .where(and(eq(accounts.orgId, orgId), eq(accounts.code, code)))
    .limit(1);
  if (!row) {
    throw new NotFoundError(`Akun ${code} tidak ditemukan di org ini.`);
  }
  return row;
}

/** Ambil akun sistem berdasarkan kode; buat idempoten bila belum ada. */
export async function ensureSystemAccount(
  exec: DbExecutor,
  orgId: string,
  def: SystemAccountDef,
): Promise<Account> {
  const [existing] = await exec
    .select()
    .from(accounts)
    .where(and(eq(accounts.orgId, orgId), eq(accounts.code, def.code)))
    .limit(1);
  if (existing) return existing;
  const [created] = await exec
    .insert(accounts)
    .values({
      orgId,
      code: def.code,
      name: def.name,
      type: def.type,
    })
    .onConflictDoNothing({ target: [accounts.orgId, accounts.code] })
    .returning();
  if (created) return created;
  return resolveAccountByCode(exec, orgId, def.code);
}

async function requireAccount(
  orgId: string,
  accountId: string,
  exec: DbExecutor = db,
): Promise<Account> {
  const [row] = await exec
    .select()
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.orgId, orgId)))
    .limit(1);
  if (!row) throw new NotFoundError("Akun tidak ditemukan.");
  return row;
}

async function requireAccountsByIds(
  exec: DbExecutor,
  orgId: string,
  accountIds: string[],
): Promise<Map<string, Account>> {
  const uniqueIds = [...new Set(accountIds)];
  if (uniqueIds.length === 0) return new Map();
  const rows = await exec
    .select()
    .from(accounts)
    .where(and(eq(accounts.orgId, orgId), inArray(accounts.id, uniqueIds)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of uniqueIds) {
    if (!byId.has(id)) {
      throw new NotFoundError("Akun tidak ditemukan.");
    }
  }
  return byId;
}

// ---------------- Fiscal period guards ----------------

/** Tolak bila periode fiskal bulan kalender `dateISO` sudah ditutup. */
export async function assertPeriodOpen(
  exec: DbExecutor,
  orgId: string,
  dateISO: string,
): Promise<void> {
  assertISODate(dateISO, "Tanggal");
  const period = dateISO.slice(0, 7);
  const [closedRow] = await exec
    .select({ id: fiscalPeriods.id })
    .from(fiscalPeriods)
    .where(
      and(
        eq(fiscalPeriods.orgId, orgId),
        eq(fiscalPeriods.periodStart, `${period}-01`),
        eq(fiscalPeriods.closed, true),
      ),
    )
    .limit(1);
  if (closedRow) {
    throw new AccountingError(
      `Periode fiskal ${period} sudah ditutup; entri tidak bisa diposting.`,
    );
  }
}

/**
 * Tolak bila ada periode fiskal tertutup pada rentang eksklusif-inklusif
 * `(afterPeriod, throughPeriod]` (format `"YYYY-MM"`).
 */
export async function assertPeriodRangeOpen(
  exec: DbExecutor,
  orgId: string,
  afterPeriod: string,
  throughPeriod: string,
): Promise<void> {
  assertYearMonth(afterPeriod, "Periode awal");
  assertYearMonth(throughPeriod, "Periode akhir");
  if (throughPeriod <= afterPeriod) return;
  const [closedRow] = await exec
    .select({ periodStart: fiscalPeriods.periodStart })
    .from(fiscalPeriods)
    .where(
      and(
        eq(fiscalPeriods.orgId, orgId),
        eq(fiscalPeriods.closed, true),
        gt(fiscalPeriods.periodStart, `${afterPeriod}-01`),
        lte(fiscalPeriods.periodStart, `${throughPeriod}-01`),
      ),
    )
    .orderBy(asc(fiscalPeriods.periodStart))
    .limit(1);
  if (closedRow) {
    const period = formatPeriodStart(closedRow.periodStart);
    throw new AccountingError(
      `Periode fiskal ${period} sudah ditutup; transaksi tidak bisa melewatinya.`,
    );
  }
}

// ---------------- Journal entries ----------------

export interface CreateEntryInput {
  date: string; // "YYYY-MM-DD"
  description?: string | null;
  source?:
    | "manual"
    | "invoice"
    | "payment"
    | "pos"
    | "payroll"
    | "depreciation";
  paymentMethod?: "cash" | "transfer" | "qris" | null;
  lines: { accountId: string; debit: number; credit: number }[];
}

export interface PostJournalEntryInput extends CreateEntryInput {
  postedAt?: Date;
}

export interface JournalEntryWithLines {
  entry: JournalEntry;
  lines: JournalLine[];
}

/**
 * Posting jurnal langsung di dalam transaksi pemanggil: validasi tanggal,
 * kepemilikan akun org, engine `validateEntry`, ambil lock `acct:<orgId>`,
 * cek `assertPeriodOpen`, lalu alokasikan `entryNumber = max+1` atomik.
 */
export async function postJournalEntry(
  tx: DbTx,
  orgId: string,
  userId: string,
  input: PostJournalEntryInput,
): Promise<JournalEntryWithLines> {
  assertISODate(input.date, "Tanggal");
  const accountById = await requireAccountsByIds(
    tx,
    orgId,
    input.lines.map((l) => l.accountId),
  );
  const lineInputs: JournalLineInput[] = input.lines.map((l) => ({
    accountCode: accountById.get(l.accountId)!.code,
    debit: l.debit,
    credit: l.credit,
  }));
  const errors = validateEntry(lineInputs);
  if (errors.length > 0) {
    throw new AccountingError(errors.join(" "));
  }
  await acquireAccountingLock(tx, orgId);
  await assertPeriodOpen(tx, orgId, input.date);

  const [{ nextNum }] = await tx
    .select({
      nextNum: sql<number>`coalesce(max(${journalEntries.entryNumber}), 0) + 1`,
    })
    .from(journalEntries)
    .where(eq(journalEntries.orgId, orgId));
  const [entry] = await tx
    .insert(journalEntries)
    .values({
      orgId,
      entryNumber: Number(nextNum),
      date: input.date,
      description: input.description ?? null,
      status: "posted",
      source: input.source ?? "manual",
      paymentMethod: input.paymentMethod ?? null,
      postedAt: input.postedAt ?? new Date(),
      createdBy: userId,
    })
    .returning();
  const lineRows = await tx
    .insert(journalLines)
    .values(
      input.lines.map((l) => ({
        orgId,
        entryId: entry.id,
        accountId: l.accountId,
        debit: l.debit,
        credit: l.credit,
      })),
    )
    .returning();
  return { entry, lines: lineRows };
}

/**
 * Buat entri jurnal DRAFT. Validasi engine (seimbang, satu sisi, integer
 * aman) + semua akun milik org. Belum berdampak pada saldo posted.
 */
export async function createJournalEntry(
  userId: string,
  orgId: string,
  input: CreateEntryInput,
): Promise<JournalEntryWithLines> {
  await requireOrgRole(userId, orgId, "member");
  assertISODate(input.date, "Tanggal");
  const accountById = await requireAccountsByIds(
    db,
    orgId,
    input.lines.map((l) => l.accountId),
  );
  const lineInputs: JournalLineInput[] = input.lines.map((l) => ({
    accountCode: accountById.get(l.accountId)!.code,
    debit: l.debit,
    credit: l.credit,
  }));
  const errors = validateEntry(lineInputs);
  if (errors.length > 0) {
    throw new AccountingError(errors.join(" "));
  }
  return db.transaction(async (tx) => {
    // Nomor jurnal dialokasikan saat draft: unique (org, entry_number) tidak
    // membolehkan placeholder duplikat, dan advisory lock per org menjamin
    // max+1 dua draft konkuren tidak bentrok.
    await acquireAccountingLock(tx, orgId);
    const [{ nextNum }] = await tx
      .select({
        nextNum: sql<number>`coalesce(max(${journalEntries.entryNumber}), 0) + 1`,
      })
      .from(journalEntries)
      .where(eq(journalEntries.orgId, orgId));
    const [entry] = await tx
      .insert(journalEntries)
      .values({
        orgId,
        entryNumber: Number(nextNum),
        date: input.date,
        description: input.description ?? null,
        status: "draft",
        source: input.source ?? "manual",
        paymentMethod: input.paymentMethod ?? null,
        createdBy: userId,
      })
      .returning();
    const lineRows = await tx
      .insert(journalLines)
      .values(
        input.lines.map((l) => ({
          orgId,
          entryId: entry.id,
          accountId: l.accountId,
          debit: l.debit,
          credit: l.credit,
        })),
      )
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "accounting.entry.create",
        entity: "journal_entry",
        entityId: entry.id,
        metadata: { date: input.date, lines: input.lines.length },
      },
      tx,
    );
    return { entry, lines: lineRows };
  });
}

/**
 * Posting: draft -> posted. Advisory lock per org (hashtext "acct:<orgId>")
 * men-serialisasi penomoran; tolak kalau periode fiskal (bulan kalender
 * tanggal entri) sudah ditutup. Re-validasi engine sebelum menulis.
 */
export async function postEntry(
  userId: string,
  orgId: string,
  entryId: string,
): Promise<JournalEntry> {
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    await acquireAccountingLock(tx, orgId);
    const [entry] = await tx
      .select()
      .from(journalEntries)
      .where(
        and(eq(journalEntries.id, entryId), eq(journalEntries.orgId, orgId)),
      )
      .limit(1)
      .for("update");
    if (!entry) throw new NotFoundError("Entri jurnal tidak ditemukan.");
    if (entry.status === "posted") return entry; // idempoten

    const lines = await tx
      .select()
      .from(journalLines)
      .where(
        and(eq(journalLines.entryId, entryId), eq(journalLines.orgId, orgId)),
      );
    const accountById = await requireAccountsByIds(
      tx,
      orgId,
      lines.map((l) => l.accountId),
    );
    const errors = validateEntry(
      lines.map((l) => ({
        accountCode: accountById.get(l.accountId)!.code,
        debit: l.debit,
        credit: l.credit,
      })),
    );
    if (errors.length > 0) throw new AccountingError(errors.join(" "));

    // Periode fiskal = kalender bulan tanggal entri; ditutup => tolak.
    await assertPeriodOpen(tx, orgId, entry.date);

    // Nomor sudah dialokasikan saat draft (createJournalEntry); posting
    // hanya mengubah status — tidak menaikkan nomor lagi.
    const [updated] = await tx
      .update(journalEntries)
      .set({ status: "posted", postedAt: new Date() })
      .where(
        and(
          eq(journalEntries.id, entryId),
          eq(journalEntries.orgId, orgId),
          // Expected-state: draft saja — posting konkuren atas entry yang
          // sudah posted tidak menaikkan nomor dua kali.
          eq(journalEntries.status, "draft"),
        ),
      )
      .returning();
    if (!updated) {
      const [fresh] = await tx
        .select()
        .from(journalEntries)
        .where(eq(journalEntries.id, entryId))
        .limit(1);
      throw new AccountingError(
        `Posting basi: entri sudah ${fresh?.status ?? "hilang"}.`,
      );
    }
    await recordAudit(
      {
        orgId,
        userId,
        action: "accounting.entry.post",
        entity: "journal_entry",
        entityId: entryId,
        metadata: { entryNumber: entry.entryNumber },
      },
      tx,
    );
    return updated;
  });
}

/** Daftar entri jurnal terbaru beserta barisnya (batched, bebas N+1). */
export async function listJournalEntries(
  orgId: string,
  limit = 50,
): Promise<JournalEntryWithLines[]> {
  const entries = await db
    .select()
    .from(journalEntries)
    .where(eq(journalEntries.orgId, orgId))
    .orderBy(desc(journalEntries.entryNumber))
    .limit(limit);
  if (entries.length === 0) return [];
  const lines = await db
    .select()
    .from(journalLines)
    .where(
      and(
        eq(journalLines.orgId, orgId),
        inArray(
          journalLines.entryId,
          entries.map((e) => e.id),
        ),
      ),
    )
    .orderBy(asc(journalLines.id));
  const byEntry = new Map<string, JournalLine[]>();
  for (const l of lines) {
    const arr = byEntry.get(l.entryId) ?? [];
    arr.push(l);
    byEntry.set(l.entryId, arr);
  }
  return entries.map((entry) => ({
    entry,
    lines: byEntry.get(entry.id) ?? [],
  }));
}

/** Buku besar: ringkasan satu entri posted untuk satu akun, saldo berjalan exact. */
export interface LedgerRow {
  entry: JournalEntry;
  debit: number;
  credit: number;
  runningBalance: number;
}

export async function listLedger(
  orgId: string,
  accountId: string,
): Promise<LedgerRow[]> {
  const account = await requireAccount(orgId, accountId);
  const rows = await db
    .select({ line: journalLines, entry: journalEntries })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        eq(journalLines.orgId, orgId),
        eq(journalLines.accountId, accountId),
        eq(journalEntries.status, "posted"),
      ),
    )
    .orderBy(
      asc(journalEntries.date),
      asc(journalEntries.entryNumber),
      asc(journalLines.id),
    );
  // Agregasi per entri: akun bisa muncul >1x di satu jurnal. Saldo berjalan
  // dihitung exact (BigInt via sumExact + accountBalance).
  const byEntry = new Map<
    string,
    { entry: JournalEntry; lines: JournalLine[] }
  >();
  for (const { line, entry } of rows) {
    const bucket = byEntry.get(entry.id);
    if (bucket) {
      bucket.lines.push(line);
    } else {
      byEntry.set(entry.id, { entry, lines: [line] });
    }
  }
  let running = 0;
  return [...byEntry.values()].map(({ entry, lines }) => {
    const debit = sumExact(lines.map((l) => l.debit));
    const credit = sumExact(lines.map((l) => l.credit));
    const delta = accountBalance(
      lines.map((l) => ({
        accountCode: account.code,
        debit: l.debit,
        credit: l.credit,
      })),
      account.type,
    );
    running = sumExact([running, delta]);
    return { entry, debit, credit, runningBalance: running };
  });
}

/** Neraca saldo posted seluruh org. */
export async function trialBalanceService(
  orgId: string,
  period?: string, // "YYYY-MM" — batasi jurnal posted pada bulan kalender tsb
): Promise<
  TrialBalance & {
    accountById: Map<string, Account>;
    accountByCode: Map<string, Account>;
  }
> {
  // cubic r3: periode tak-valid -> error jelas, bukan laporan kosong diam
  if (period !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw new NotFoundError("Periode harus format YYYY-MM (bulan 01-12).");
  }
  // Dua bacaan independen (pool db, bukan tx; tanpa gate) — jalur bersamaan.
  const [accountRows, rows] = await Promise.all([
    db.select().from(accounts).where(eq(accounts.orgId, orgId)),
    db
      .select({ line: journalLines })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
      .where(
        and(
          eq(journalLines.orgId, orgId),
          eq(journalEntries.status, "posted"),
          period
            ? sql`to_char(${journalEntries.date}::text::date, 'YYYY-MM') = ${period}`
            : undefined,
        ),
      ),
  ]);
  const types: Record<string, AccountType> = {};
  const accountById = new Map<string, Account>();
  const accountByCode = new Map<string, Account>();
  for (const a of accountRows) {
    types[a.code] = a.type;
    accountById.set(a.id, a);
    accountByCode.set(a.code, a);
  }
  const entries = rows.map((r) => {
    const a = accountById.get(r.line.accountId)!;
    return {
      accountCode: a.code,
      debit: r.line.debit,
      credit: r.line.credit,
    };
  });
  return { ...trialBalance([entries], types), accountById, accountByCode };
}

// ---------------- Close period ----------------

/** Tutup periode fiskal (kalender bulan). Admin saja. */
export async function closePeriod(
  userId: string,
  orgId: string,
  yearMonth: string, // "YYYY-MM"
): Promise<void> {
  await requireOrgRole(userId, orgId, "admin");
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
    throw new AccountingError("Format periode harus YYYY-MM.");
  }
  const month = Number(yearMonth.slice(5));
  if (month < 1 || month > 12) {
    throw new AccountingError(
      `Bulan periode tidak valid: ${yearMonth} (01-12).`,
    );
  }
  await db.transaction(async (tx) => {
    await acquireAccountingLock(tx, orgId);
    await tx
      .insert(fiscalPeriods)
      .values({
        orgId,
        periodStart: `${yearMonth}-01`,
        closed: true,
        closedBy: userId,
      })
      .onConflictDoUpdate({
        target: [fiscalPeriods.orgId, fiscalPeriods.periodStart],
        set: { closed: true, closedBy: userId },
      });
    await recordAudit(
      {
        orgId,
        userId,
        action: "accounting.period.close",
        entity: "fiscal_period",
        entityId: yearMonth,
      },
      tx,
    );
  });
}

// ---------------- Laporan ----------------

export interface IncomeStatement {
  revenue: { account: Account; balance: number }[];
  expense: { account: Account; balance: number }[];
  netIncome: number;
}

export async function incomeStatement(
  orgId: string,
  period?: string, // "YYYY-MM"
): Promise<IncomeStatement> {
  const tb = await trialBalanceService(orgId, period);
  return incomeStatementFromTb(tb);
}

/** Laporan laba rugi dari trial balance yang sudah diambil (satu snapshot). */
function incomeStatementFromTb(
  tb: Awaited<ReturnType<typeof trialBalanceService>>,
): IncomeStatement {
  const revenue: IncomeStatement["revenue"] = [];
  const expense: IncomeStatement["expense"] = [];
  for (const line of tb.lines) {
    const account = tb.accountByCode.get(line.accountCode);
    if (!account) continue;
    if (account.type === "revenue")
      revenue.push({ account, balance: line.balance });
    if (account.type === "expense")
      expense.push({ account, balance: line.balance });
  }
  const netIncome = sumExact([
    ...revenue.map((r) => r.balance),
    ...expense.map((r) => -r.balance),
  ]);
  return { revenue, expense, netIncome };
}

export interface BalanceSheet {
  asset: { account: Account; balance: number }[];
  liability: { account: Account; balance: number }[];
  equity: { account: Account; balance: number }[];
  /** Plug laba ditahan: revenue - expense periode berjalan. */
  retainedEarnings: number;
  balanced: boolean;
}

// cubic r3 accounting:515 — SATU implementasi neraca; balanceSheet dan
// financialReports memakai helper ini supaya tidak drift.
function balanceFromTb(
  tb: Awaited<ReturnType<typeof trialBalanceService>>,
): BalanceSheet {
  const asset: BalanceSheet["asset"] = [];
  const liability: BalanceSheet["liability"] = [];
  const equity: BalanceSheet["equity"] = [];
  for (const l of tb.lines) {
    const account = tb.accountByCode.get(l.accountCode);
    if (!account) continue;
    if (account.type === "asset") asset.push({ account, balance: l.balance });
    else if (account.type === "liability")
      liability.push({ account, balance: l.balance });
    else if (account.type === "equity")
      equity.push({ account, balance: l.balance });
  }
  const sum = (xs: { balance: number }[]) =>
    sumExact(xs.map((x) => x.balance));
  const retainedEarnings = incomeStatementFromTb(tb).netIncome;
  const totalAsset = sum(asset);
  const totalRhs = sumExact([
    sum(liability),
    sum(equity),
    retainedEarnings,
  ]);
  return {
    asset,
    liability,
    equity,
    retainedEarnings,
    balanced: totalAsset === totalRhs,
  };
}

export async function balanceSheet(orgId: string): Promise<BalanceSheet> {
  // Satu snapshot trial balance untuk SEMUA komponen (cubic P2
  // accounting:444) — income statement dihitung dari tb yang sama, bukan
  // query kedua, sehingga concurrent posting tidak bisa menghasilkan
  // neraca self-inconsistent.
  const tb = await trialBalanceService(orgId);
  return balanceFromTb(tb);
}

// ---------------- Laporan gabungan (cubic pr8 laporan:67/:68) ----------------

export interface FinancialReports {
  income: IncomeStatement;
  balance: BalanceSheet;
}

/**
 * Satu pemanggilan untuk halaman laporan: snapshot kumulatif untuk neraca
 * (laba ditahan kumulatif, `balanced` konsisten) plus — bila `period` diisi —
 * snapshot kedua berfilter bulan kalender untuk Laba Rugi "periode berjalan".
 * Tanpa period, satu scan saja (income dihitung dari snapshot yang sama).
 */
export async function financialReports(
  orgId: string,
  period?: string, // "YYYY-MM"
): Promise<FinancialReports> {
  const tb = await trialBalanceService(orgId);
  const income = period
    ? incomeStatementFromTb(await trialBalanceService(orgId, period))
    : incomeStatementFromTb(tb);
  // cubic r3 accounting:515 — hitung neraca lewat SATU implementasi
  // (helper yang sama dipakai balanceSheet) supaya tidak drift.
  const balance = balanceFromTb(tb);
  return {
    income,
    balance,
  };
}
