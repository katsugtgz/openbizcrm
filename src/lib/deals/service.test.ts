import { beforeEach, describe, expect, it, vi } from "vitest";

type Query = { sql: string; params: unknown[] };

const fake = vi.hoisted(() => ({
  queries: [] as Query[],
  rows: [] as unknown[][],
  requireOrgRole: vi.fn(),
  recordAudit: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const schema = await import("@/db/schema");
  const db = drizzle.mock({ schema });
  type Prepared = ReturnType<typeof db._.session.prepareQuery>;
  db._.session.prepareQuery = ((query: Query) => {
    fake.queries.push({ sql: query.sql, params: query.params });
    const prepared = {
      execute: async () => fake.rows.shift() ?? [],
      setToken: () => prepared,
    };
    return prepared as unknown as Prepared;
  }) as typeof db._.session.prepareQuery;
  db._.session.transaction = ((run: (tx: typeof db) => Promise<unknown>) =>
    run(db)) as unknown as typeof db._.session.transaction;
  return { db };
});

vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: fake.requireOrgRole,
}));

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: fake.recordAudit,
}));

import {
  NEXT_QUOTATION_STATUS,
  normalizeStageName,
  stageOutcome,
} from "@/lib/deals/labels";
import { createDeal } from "@/lib/deals/service";
import { ValidationError } from "@/lib/safe-redirect-error";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const PIPELINE = "33333333-3333-4333-8333-333333333333";
const STAGE = "44444444-4444-4444-8444-444444444444";
const COMPANY = "55555555-5555-4555-8555-555555555555";

beforeEach(() => {
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockReset();
  fake.requireOrgRole.mockResolvedValue({ role: "member" });
  fake.recordAudit.mockReset();
  fake.recordAudit.mockResolvedValue({});
});

describe("deals labels", () => {
  it("normalizes stage names and derives outcome", () => {
    expect(normalizeStageName("  Close Won  ")).toBe("close won");
    expect(stageOutcome("Close Won")).toBe("won");
    expect(stageOutcome("  close lost  ")).toBe("lost");
    expect(stageOutcome("Quotation Dikirim")).toBe("open");
  });

  it("defines valid quotation state transitions", () => {
    expect(NEXT_QUOTATION_STATUS.draft.map((n) => n.value)).toEqual(["sent"]);
    expect(NEXT_QUOTATION_STATUS.sent.map((n) => n.value)).toEqual([
      "accepted",
      "rejected",
    ]);
    expect(NEXT_QUOTATION_STATUS.accepted).toEqual([]);
    expect(NEXT_QUOTATION_STATUS.rejected).toEqual([]);
  });
});

describe("createDeal lifecycle invariant", () => {
  it("rejects creating a deal directly in Close Won", async () => {
    fake.rows.push(
      [{ id: PIPELINE }],
      [{ id: STAGE, name: "Close Won", pipelineId: PIPELINE }],
    );

    await expect(
      createDeal(USER, ORG, {
        pipelineId: PIPELINE,
        stageId: STAGE,
        companyId: COMPANY,
        title: "Shortcut Won",
        value: 1_000_000,
      }),
    ).rejects.toThrow(ValidationError);

    expect(
      fake.queries.some((q) => /insert into "crm_deals"/i.test(q.sql)),
    ).toBe(false);
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });

  it("rejects creating a deal directly in normalized close lost", async () => {
    fake.rows.push(
      [{ id: PIPELINE }],
      [{ id: STAGE, name: "  close lost  ", pipelineId: PIPELINE }],
    );

    await expect(
      createDeal(USER, ORG, {
        pipelineId: PIPELINE,
        stageId: STAGE,
        companyId: COMPANY,
        title: "Shortcut Lost",
        value: 500_000,
      }),
    ).rejects.toThrow(ValidationError);

    expect(
      fake.queries.some((q) => /insert into "crm_deals"/i.test(q.sql)),
    ).toBe(false);
  });

  it("creates an open deal with closedAt = null when stage is open", async () => {
    const insertedRow = {
      id: "66666666-6666-4666-8666-666666666666",
      orgId: ORG,
      pipelineId: PIPELINE,
      stageId: STAGE,
      companyId: COMPANY,
      contactId: null,
      ownerUserId: null,
      title: "Deal Normal",
      value: 2_500_000,
      status: "open" as const,
      quotationStatus: "draft" as const,
      closedAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    };
    fake.rows.push(
      [{ id: PIPELINE }],
      [{ id: STAGE, name: "Leads Baru", pipelineId: PIPELINE }],
      [{ id: COMPANY }],
      [insertedRow],
    );

    const deal = await createDeal(USER, ORG, {
      pipelineId: PIPELINE,
      stageId: STAGE,
      companyId: COMPANY,
      title: "Deal Normal",
      value: 2_500_000,
    });

    expect(deal.status).toBe("open");
    expect(deal.closedAt).toBeNull();
    const insert = fake.queries.find((q) =>
      /insert into "crm_deals"/i.test(q.sql),
    );
    expect(insert).toBeDefined();
    expect(insert!.params).toContain("open");
    expect(fake.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        userId: USER,
        action: "crm.deal.create",
        entity: "crm_deal",
        entityId: insertedRow.id,
      }),
    );
  });
});
