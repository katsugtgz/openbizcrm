import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountingError } from "@/lib/accounting/engine";

const fake = vi.hoisted(() => ({
  assetRows: [] as unknown[],
  updateResults: [] as unknown[][],
  callOrder: [] as string[],
  orphanInserts: 0,
  acquireAccountingLock: vi.fn(async () => undefined),
  assertPeriodOpen: vi.fn(async () => undefined),
  assertPeriodRangeOpen: vi.fn(async () => undefined),
  postJournalEntry: vi.fn(async () => {
    fake.callOrder.push("postJournalEntry");
    return { entry: { id: "je-1", entryNumber: 1 }, lines: [] };
  }),
  recordAudit: vi.fn(async () => undefined),
  transactionCount: 0,
}));

vi.mock("@/lib/org-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/org-scope")>();
  return {
    ...actual,
    requireOrgRole: vi.fn(async () => ({ role: "admin" })),
  };
});

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: fake.recordAudit,
}));

vi.mock("@/lib/accounting/service", () => ({
  acquireAccountingLock: fake.acquireAccountingLock,
  assertPeriodOpen: fake.assertPeriodOpen,
  assertPeriodRangeOpen: fake.assertPeriodRangeOpen,
  postJournalEntry: fake.postJournalEntry,
}));

vi.mock("@/db", () => {
  const makeTx = () => {
    const selectChain: Record<string, unknown> = {
      from: () => selectChain,
      where: () => selectChain,
      orderBy: () => selectChain,
      for: () => Promise.resolve(fake.assetRows),
      limit: () => selectChain,
    };
    return {
      execute: vi.fn(async () => []),
      select: vi.fn(() => selectChain),
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn(async () => {
              fake.callOrder.push("update");
              return fake.updateResults.shift() ?? [];
            }),
          })),
        })),
      })),
      insert: vi.fn(() => ({
        values: vi.fn(() => {
          fake.orphanInserts += 1;
          fake.callOrder.push("rawInsert");
          return {
            returning: vi.fn(async () => [{ id: "raw-je-1" }]),
          };
        }),
      })),
    };
  };

  return {
    db: {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
        fake.transactionCount += 1;
        return cb(makeTx());
      }),
    },
  };
});

import {
  AssetError,
  monthlyDepreciation,
  monthsBetweenExclusive,
  runMonthlyDepreciation,
} from "./service";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

function makeAsset(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "asset-1",
    orgId: ORG_ID,
    name: "Laptop",
    cost: 12_000_000,
    salvageValue: 0,
    usefulLifeMonths: 24,
    acquiredDate: "2026-01-15",
    totalDepreciated: 0,
    status: "active",
    disposalDate: null,
    lastDepreciatedPeriod: null,
    depreciationExpenseAccountId: "acc-exp",
    accumulatedDepreciationAccountId: "acc-accum",
    ...overrides,
  };
}

beforeEach(() => {
  fake.assetRows = [];
  fake.updateResults = [];
  fake.callOrder = [];
  fake.orphanInserts = 0;
  fake.transactionCount = 0;
  vi.clearAllMocks();
  fake.assertPeriodRangeOpen.mockResolvedValue(undefined);
  fake.postJournalEntry.mockImplementation(async () => {
    fake.callOrder.push("postJournalEntry");
    return { entry: { id: "je-1", entryNumber: 1 }, lines: [] };
  });
});

describe("assets pure helpers", () => {
  it("computes floor monthly depreciation and exclusive month counts", () => {
    expect(
      monthlyDepreciation({
        cost: 12_000_000,
        salvageValue: 0,
        usefulLifeMonths: 24,
      }),
    ).toBe(500_000);
    expect(
      monthlyDepreciation({ cost: 20, salvageValue: 0, usefulLifeMonths: 24 }),
    ).toBe(0);
    expect(monthsBetweenExclusive("2025-12", "2026-03")).toBe(3);
  });
});

describe("runMonthlyDepreciation", () => {
  it("writes NO orphan journal entry when conditional UPDATE returns empty (concurrent state change)", async () => {
    fake.assetRows = [makeAsset()];
    fake.updateResults = [[]]; // simulate row changed/disposed before conditional update

    const result = await runMonthlyDepreciation(USER_ID, ORG_ID, "2026-03");

    expect(result).toEqual({ processed: 0, totalAmount: 0, skipped: 1 });
    expect(fake.callOrder).toEqual(["update"]);
    expect(fake.postJournalEntry).not.toHaveBeenCalled();
    expect(fake.orphanInserts).toBe(0);
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });

  it("executes conditional UPDATE before postJournalEntry on active assets", async () => {
    const asset = makeAsset();
    fake.assetRows = [asset];
    fake.updateResults = [[{ ...asset, totalDepreciated: 1_500_000 }]];

    const result = await runMonthlyDepreciation(USER_ID, ORG_ID, "2026-03");

    expect(result).toEqual({ processed: 1, totalAmount: 1_500_000, skipped: 0 });
    expect(fake.acquireAccountingLock).toHaveBeenCalledTimes(1);
    expect(fake.assertPeriodRangeOpen).toHaveBeenCalledWith(
      expect.anything(),
      ORG_ID,
      "2025-12",
      "2026-03",
    );
    expect(fake.callOrder).toEqual(["update", "postJournalEntry"]);
    expect(fake.orphanInserts).toBe(0);
    expect(fake.postJournalEntry).toHaveBeenCalledWith(
      expect.anything(),
      ORG_ID,
      USER_ID,
      {
        date: "2026-03-31",
        description: "Penyusutan Laptop",
        source: "depreciation",
        lines: [
          { accountId: "acc-exp", debit: 1_500_000, credit: 0 },
          { accountId: "acc-accum", debit: 0, credit: 1_500_000 },
        ],
      },
    );
    expect(fake.recordAudit).toHaveBeenCalledTimes(1);
  });

  it("skips stale asset and posts journal only for assets whose UPDATE succeeded", async () => {
    const stale = makeAsset({ id: "asset-stale", name: "Stale" });
    const fresh = makeAsset({
      id: "asset-fresh",
      name: "Fresh",
      acquiredDate: "2026-03-01",
    });
    fake.assetRows = [stale, fresh];
    fake.updateResults = [[], [{ ...fresh, totalDepreciated: 500_000 }]];

    const result = await runMonthlyDepreciation(USER_ID, ORG_ID, "2026-03");

    expect(result).toEqual({ processed: 1, totalAmount: 500_000, skipped: 1 });
    expect(fake.callOrder).toEqual(["update", "update", "postJournalEntry"]);
    expect(fake.postJournalEntry).toHaveBeenCalledTimes(1);
    expect(fake.postJournalEntry).toHaveBeenCalledWith(
      expect.anything(),
      ORG_ID,
      USER_ID,
      expect.objectContaining({ description: "Penyusutan Fresh" }),
    );
  });

  it("aborts before updating asset or posting journal when a fiscal period in range is closed", async () => {
    fake.assetRows = [makeAsset()];
    fake.assertPeriodRangeOpen.mockRejectedValueOnce(
      new AccountingError("Periode fiskal 2026-02 sudah ditutup."),
    );

    await expect(
      runMonthlyDepreciation(USER_ID, ORG_ID, "2026-03"),
    ).rejects.toThrow(/ditutup/);
    expect(fake.callOrder).toEqual([]);
    expect(fake.postJournalEntry).not.toHaveBeenCalled();
  });

  it("rejects invalid period format before opening a transaction", async () => {
    await expect(
      runMonthlyDepreciation(USER_ID, ORG_ID, "2026-13"),
    ).rejects.toThrow(AssetError);
    expect(fake.transactionCount).toBe(0);
  });
});
