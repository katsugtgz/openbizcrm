import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbExecutor, DbTx } from "@/db";

// Unit tests (Node environment, no live Postgres).
// Covers trialBalanceService parallel reads, O(1) report lookups,
// period/account helpers, postJournalEntry, listJournalEntries, and
// entry-level listLedger exact arithmetic.
const fake = vi.hoisted(() => {
  const chain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {
      from: () => c,
      innerJoin: () => c,
      where: () => c,
      orderBy: () => c,
      limit: () => c,
      for: () => c,
      then: (done: (v: unknown[]) => unknown) =>
        Promise.resolve().then(() => done(rows)),
    };
    return c;
  };
  return { chain, select: vi.fn() };
});

vi.mock("@/db", () => ({ db: { select: fake.select } }));

import { NotFoundError } from "@/lib/org-scope";
import { AccountingError } from "./engine";
import * as svc from "./service";

const ACCOUNTS = [
  { id: "acc-cash", orgId: "org-1", code: "1-1000", name: "Kas", type: "asset" },
  {
    id: "acc-eq",
    orgId: "org-1",
    code: "3-1000",
    name: "Modal",
    type: "equity",
  },
  {
    id: "acc-rev",
    orgId: "org-1",
    code: "4-1000",
    name: "Pendapatan",
    type: "revenue",
  },
  {
    id: "acc-exp",
    orgId: "org-1",
    code: "5-1000",
    name: "Beban",
    type: "expense",
  },
];
const LINES = [
  { line: { accountId: "acc-cash", debit: 1_500, credit: 0 } },
  { line: { accountId: "acc-eq", debit: 0, credit: 500 } },
  { line: { accountId: "acc-rev", debit: 0, credit: 1_200 } },
  { line: { accountId: "acc-exp", debit: 200, credit: 0 } },
];

function makeFakeExec(opts?: {
  selectQueue?: unknown[][];
  insertReturningQueue?: unknown[][];
}) {
  const selectQueue = [...(opts?.selectQueue ?? [])];
  const insertQueue = [...(opts?.insertReturningQueue ?? [])];
  const callOrder: string[] = [];
  const insertedPayloads: unknown[] = [];

  const selectChain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {
      from: () => c,
      innerJoin: () => c,
      where: () => c,
      orderBy: () => c,
      limit: () => c,
      for: () => c,
      then: (done: (v: unknown[]) => unknown) =>
        Promise.resolve().then(() => done(rows)),
    };
    return c;
  };

  const select = vi.fn(() => {
    callOrder.push("select");
    return selectChain(selectQueue.shift() ?? []);
  });

  const insert = vi.fn(() => ({
    values: vi.fn((vals: unknown) => {
      callOrder.push("insert");
      insertedPayloads.push(vals);
      const rows = insertQueue.shift() ?? [];
      return {
        returning: vi.fn(async () => rows),
        onConflictDoNothing: vi.fn(() => ({
          returning: vi.fn(async () => rows),
        })),
      };
    }),
  }));

  const execute = vi.fn(async () => {
    callOrder.push("execute");
    return [];
  });

  return {
    exec: { select, insert, execute } as unknown as DbExecutor & DbTx,
    select,
    insert,
    execute,
    callOrder,
    insertedPayloads,
  };
}

beforeEach(() => fake.select.mockReset());

describe("trialBalanceService & reports", () => {
  it("starts account and line reads concurrently and indexes accounts by id and code", async () => {
    fake.select
      .mockImplementationOnce(() => fake.chain(ACCOUNTS))
      .mockImplementationOnce(() => fake.chain(LINES));
    const pending = svc.trialBalanceService("org-1");
    expect(fake.select).toHaveBeenCalledTimes(2);
    const tb = await pending;
    expect(tb.totalDebit).toBe(1_700);
    expect(tb.totalCredit).toBe(1_700);
    expect(tb.balanced).toBe(true);
    expect(tb.accountById.get("acc-cash")?.code).toBe("1-1000");
    expect(tb.accountByCode.get("4-1000")?.id).toBe("acc-rev");
  });

  it("rejects invalid period before issuing any DB query", async () => {
    await expect(svc.trialBalanceService("org-1", "2026-13")).rejects.toThrow(
      NotFoundError,
    );
    expect(fake.select).not.toHaveBeenCalled();
  });

  it("computes incomeStatement and balanceSheet via accountByCode lookup", async () => {
    fake.select
      .mockImplementationOnce(() => fake.chain(ACCOUNTS))
      .mockImplementationOnce(() => fake.chain(LINES));
    const inc = await svc.incomeStatement("org-1");
    expect(inc.netIncome).toBe(1_000);
    expect(inc.revenue).toHaveLength(1);
    expect(inc.expense).toHaveLength(1);

    fake.select
      .mockImplementationOnce(() => fake.chain(ACCOUNTS))
      .mockImplementationOnce(() => fake.chain(LINES));
    const bs = await svc.balanceSheet("org-1");
    expect(bs.balanced).toBe(true);
    expect(bs.retainedEarnings).toBe(1_000);
    expect(bs.asset[0].balance).toBe(1_500);
    expect(bs.equity[0].balance).toBe(500);
  });
});

describe("assertPeriodOpen & assertPeriodRangeOpen", () => {
  it("assertPeriodOpen passes when period is open and rejects closed or malformed dates", async () => {
    const openExec = makeFakeExec({ selectQueue: [[]] });
    await expect(
      svc.assertPeriodOpen(openExec.exec, "org-1", "2026-11-15"),
    ).resolves.toBeUndefined();

    const closedExec = makeFakeExec({ selectQueue: [[{ id: "fp-1" }]] });
    await expect(
      svc.assertPeriodOpen(closedExec.exec, "org-1", "2026-11-15"),
    ).rejects.toThrow(/2026-11.*ditutup/);

    const badDateExec = makeFakeExec();
    await expect(
      svc.assertPeriodOpen(badDateExec.exec, "org-1", "2026-02-30"),
    ).rejects.toThrow(AccountingError);
    expect(badDateExec.select).not.toHaveBeenCalled();
  });

  it("assertPeriodRangeOpen short-circuits empty ranges and rejects closed ranges", async () => {
    const noopExec = makeFakeExec();
    await expect(
      svc.assertPeriodRangeOpen(noopExec.exec, "org-1", "2026-05", "2026-05"),
    ).resolves.toBeUndefined();
    expect(noopExec.select).not.toHaveBeenCalled();

    const openExec = makeFakeExec({ selectQueue: [[]] });
    await expect(
      svc.assertPeriodRangeOpen(openExec.exec, "org-1", "2026-01", "2026-03"),
    ).resolves.toBeUndefined();
    expect(openExec.select).toHaveBeenCalledTimes(1);

    const closedExec = makeFakeExec({
      selectQueue: [[{ periodStart: "2026-02-01" }]],
    });
    await expect(
      svc.assertPeriodRangeOpen(closedExec.exec, "org-1", "2026-01", "2026-03"),
    ).rejects.toThrow(/2026-02.*ditutup/);

    const badExec = makeFakeExec();
    await expect(
      svc.assertPeriodRangeOpen(badExec.exec, "org-1", "2026-13", "2026-03"),
    ).rejects.toThrow(AccountingError);
    expect(badExec.select).not.toHaveBeenCalled();
  });
});

describe("resolveAccountByCode & ensureSystemAccount", () => {
  it("resolveAccountByCode returns account or throws NotFoundError", async () => {
    const found = makeFakeExec({ selectQueue: [[ACCOUNTS[0]]] });
    await expect(
      svc.resolveAccountByCode(found.exec, "org-1", "1-1000"),
    ).resolves.toEqual(ACCOUNTS[0]);

    const missing = makeFakeExec({ selectQueue: [[]] });
    await expect(
      svc.resolveAccountByCode(missing.exec, "org-1", "9-9999"),
    ).rejects.toThrow(NotFoundError);
  });

  it("ensureSystemAccount returns existing without insert, inserts on miss, and handles conflicts", async () => {
    const ppn = {
      id: "acc-ppn",
      orgId: "org-1",
      code: svc.PPN_OUT_CODE,
      name: "PPN Keluaran",
      type: "liability",
    };

    const existing = makeFakeExec({ selectQueue: [[ppn]] });
    await expect(
      svc.ensureSystemAccount(existing.exec, "org-1", svc.PPN_OUT_ACCOUNT),
    ).resolves.toEqual(ppn);
    expect(existing.insert).not.toHaveBeenCalled();

    const created = makeFakeExec({
      selectQueue: [[]],
      insertReturningQueue: [[ppn]],
    });
    await expect(
      svc.ensureSystemAccount(created.exec, "org-1", svc.PPN_OUT_ACCOUNT),
    ).resolves.toEqual(ppn);
    expect(created.insert).toHaveBeenCalledTimes(1);

    // Concurrent conflict: onConflictDoNothing().returning() returns [], falls back to resolveAccountByCode.
    const raced = makeFakeExec({
      selectQueue: [[], [ppn]],
      insertReturningQueue: [[]],
    });
    await expect(
      svc.ensureSystemAccount(raced.exec, "org-1", svc.PPN_OUT_ACCOUNT),
    ).resolves.toEqual(ppn);
    expect(raced.select).toHaveBeenCalledTimes(2);
  });
});

describe("postJournalEntry", () => {
  it("rejects invalid date, missing accounts, and unbalanced entries before acquiring lock", async () => {
    const badDate = makeFakeExec();
    await expect(
      svc.postJournalEntry(badDate.exec, "org-1", "user-1", {
        date: "2026-02-30",
        lines: [
          { accountId: "acc-cash", debit: 100, credit: 0 },
          { accountId: "acc-rev", debit: 0, credit: 100 },
        ],
      }),
    ).rejects.toThrow(AccountingError);
    expect(badDate.execute).not.toHaveBeenCalled();

    const missingAcc = makeFakeExec({ selectQueue: [[ACCOUNTS[0]]] });
    await expect(
      svc.postJournalEntry(missingAcc.exec, "org-1", "user-1", {
        date: "2026-11-01",
        lines: [
          { accountId: "acc-cash", debit: 100, credit: 0 },
          { accountId: "acc-other-org", debit: 0, credit: 100 },
        ],
      }),
    ).rejects.toThrow(NotFoundError);
    expect(missingAcc.execute).not.toHaveBeenCalled();

    const unbalanced = makeFakeExec({
      selectQueue: [[ACCOUNTS[0], ACCOUNTS[2]]],
    });
    await expect(
      svc.postJournalEntry(unbalanced.exec, "org-1", "user-1", {
        date: "2026-11-01",
        lines: [
          { accountId: "acc-cash", debit: 100, credit: 0 },
          { accountId: "acc-rev", debit: 0, credit: 50 },
        ],
      }),
    ).rejects.toThrow(/selisih 50/);
    expect(unbalanced.execute).not.toHaveBeenCalled();
  });

  it("acquires advisory lock, rejects closed fiscal period before insert, and posts max+1 atomically", async () => {
    const closed = makeFakeExec({
      selectQueue: [[ACCOUNTS[0], ACCOUNTS[2]], [{ id: "fp-closed" }]],
    });
    await expect(
      svc.postJournalEntry(closed.exec, "org-1", "user-1", {
        date: "2026-10-15",
        lines: [
          { accountId: "acc-cash", debit: 100, credit: 0 },
          { accountId: "acc-rev", debit: 0, credit: 100 },
        ],
      }),
    ).rejects.toThrow(/2026-10.*ditutup/);
    expect(closed.execute).toHaveBeenCalledTimes(1);
    expect(closed.insert).not.toHaveBeenCalled();

    const customPostedAt = new Date("2026-11-01T12:00:00Z");
    const entryRow = {
      id: "je-5",
      orgId: "org-1",
      entryNumber: 5,
      date: "2026-11-01",
      description: "Penjualan",
      status: "posted",
      source: "invoice",
      paymentMethod: "transfer",
      postedAt: customPostedAt,
    };
    const lineRows = [
      { id: "jl-1", entryId: "je-5", accountId: "acc-cash", debit: 100, credit: 0 },
      { id: "jl-2", entryId: "je-5", accountId: "acc-rev", debit: 0, credit: 100 },
    ];
    const ok = makeFakeExec({
      selectQueue: [[ACCOUNTS[0], ACCOUNTS[2]], [], [{ nextNum: 5 }]],
      insertReturningQueue: [[entryRow], lineRows],
    });
    const res = await svc.postJournalEntry(ok.exec, "org-1", "user-1", {
      date: "2026-11-01",
      description: "Penjualan",
      source: "invoice",
      paymentMethod: "transfer",
      postedAt: customPostedAt,
      lines: [
        { accountId: "acc-cash", debit: 100, credit: 0 },
        { accountId: "acc-rev", debit: 0, credit: 100 },
      ],
    });
    expect(res).toEqual({ entry: entryRow, lines: lineRows });
    // Select accounts -> lock execute -> select closed period -> select max+1 -> insert entry -> insert lines.
    expect(ok.callOrder).toEqual([
      "select",
      "execute",
      "select",
      "select",
      "insert",
      "insert",
    ]);
    expect(ok.insertedPayloads[0]).toMatchObject({
      entryNumber: 5,
      status: "posted",
      source: "invoice",
      postedAt: customPostedAt,
    });
  });
});

describe("listJournalEntries & entry-level listLedger", () => {
  it("listJournalEntries short-circuits when empty and batches lines otherwise", async () => {
    fake.select.mockImplementationOnce(() => fake.chain([]));
    await expect(svc.listJournalEntries("org-1")).resolves.toEqual([]);
    expect(fake.select).toHaveBeenCalledTimes(1);

    fake.select.mockReset();
    const entries = [
      { id: "je-2", entryNumber: 2, date: "2026-11-02" },
      { id: "je-1", entryNumber: 1, date: "2026-11-01" },
    ];
    const lines = [
      { id: "l-1", entryId: "je-1", accountId: "acc-cash", debit: 100, credit: 0 },
      { id: "l-2", entryId: "je-2", accountId: "acc-cash", debit: 200, credit: 0 },
      { id: "l-3", entryId: "je-1", accountId: "acc-rev", debit: 0, credit: 100 },
    ];
    fake.select
      .mockImplementationOnce(() => fake.chain(entries))
      .mockImplementationOnce(() => fake.chain(lines));
    const grouped = await svc.listJournalEntries("org-1", 50);
    expect(fake.select).toHaveBeenCalledTimes(2);
    expect(grouped).toEqual([
      { entry: entries[0], lines: [lines[1]] },
      { entry: entries[1], lines: [lines[0], lines[2]] },
    ]);
  });

  it("listLedger collapses same-entry lines and computes exact runningBalance for asset & revenue", async () => {
    const e1 = { id: "je-1", date: "2026-11-01", entryNumber: 1, description: "Split" };
    const e2 = { id: "je-2", date: "2026-11-02", entryNumber: 2, description: "Keluar" };
    fake.select
      .mockImplementationOnce(() => fake.chain([ACCOUNTS[0]]))
      .mockImplementationOnce(() =>
        fake.chain([
          { line: { id: "l1", debit: 300, credit: 0 }, entry: e1 },
          { line: { id: "l2", debit: 200, credit: 0 }, entry: e1 },
          { line: { id: "l3", debit: 0, credit: 120 }, entry: e2 },
        ]),
      );
    const assetLedger = await svc.listLedger("org-1", "acc-cash");
    expect(assetLedger).toEqual([
      { entry: e1, debit: 500, credit: 0, runningBalance: 500 },
      { entry: e2, debit: 0, credit: 120, runningBalance: 380 },
    ]);

    fake.select.mockReset();
    fake.select
      .mockImplementationOnce(() => fake.chain([ACCOUNTS[2]]))
      .mockImplementationOnce(() =>
        fake.chain([
          { line: { id: "l4", debit: 0, credit: 1_000 }, entry: e1 },
          { line: { id: "l5", debit: 250, credit: 0 }, entry: e2 },
        ]),
      );
    const revLedger = await svc.listLedger("org-1", "acc-rev");
    expect(revLedger).toEqual([
      { entry: e1, debit: 0, credit: 1_000, runningBalance: 1_000 },
      { entry: e2, debit: 250, credit: 0, runningBalance: 750 },
    ]);
  });

  it("listLedger rejects running balance overflow past MAX_SAFE_INTEGER", async () => {
    const half = 4_503_599_627_370_496; // 2^52 -> 2 * half = MAX_SAFE + 1
    const e1 = { id: "je-1", date: "2026-11-01", entryNumber: 1, description: "Big1" };
    const e2 = { id: "je-2", date: "2026-11-02", entryNumber: 2, description: "Big2" };
    fake.select
      .mockImplementationOnce(() => fake.chain([ACCOUNTS[0]]))
      .mockImplementationOnce(() =>
        fake.chain([
          { line: { id: "l1", debit: half, credit: 0 }, entry: e1 },
          { line: { id: "l2", debit: half, credit: 0 }, entry: e2 },
        ]),
      );
    await expect(svc.listLedger("org-1", "acc-cash")).rejects.toThrow(/MAX_SAFE/);
  });
});
