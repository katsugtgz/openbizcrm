import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError, OrgScopeError } from "@/lib/org-scope";

type Query = { sql: string; params: unknown[]; via: "db" | "tx" };

const fake = vi.hoisted(() => ({
  queries: [] as Query[],
  rows: [] as unknown[][],
  txToken: null as unknown,
  requireOrgRole: vi.fn(),
  recordAudit: vi.fn(),
  sendWaNotify: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const schema = await import("@/db/schema");
  const attach = (
    instance: ReturnType<typeof drizzle.mock>,
    via: "db" | "tx",
  ) => {
    type Prepared = ReturnType<typeof instance._.session.prepareQuery>;
    instance._.session.prepareQuery = ((query: {
      sql: string;
      params: unknown[];
    }) => {
      fake.queries.push({ sql: query.sql, params: query.params, via });
      const prepared = {
        execute: async () => fake.rows.shift() ?? [],
        setToken: () => prepared,
      };
      return prepared as unknown as Prepared;
    }) as typeof instance._.session.prepareQuery;
    return instance;
  };
  const db = attach(drizzle.mock({ schema }), "db");
  const tx = attach(drizzle.mock({ schema }), "tx");
  fake.txToken = tx;
  db.transaction = (async (fn: (t: typeof tx) => Promise<unknown>) =>
    fn(tx)) as unknown as typeof db.transaction;
  return { db };
});

vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: fake.requireOrgRole,
}));

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: fake.recordAudit,
}));

vi.mock("@/lib/whatsapp/hr-notify", () => ({
  sendWaNotify: fake.sendWaNotify,
}));

import { PENALTY_LIST_LIMIT, issuePenalty, listPenalties } from "./service";
import { PenaltyValidationError } from "./validate";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const EMP_ID = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.clearAllMocks();
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockResolvedValue({ role: "admin" });
  fake.recordAudit.mockResolvedValue({ id: "audit-1" });
  fake.sendWaNotify.mockResolvedValue(undefined);
});

describe("issuePenalty", () => {
  it("enforces admin role before validation or DB access", async () => {
    fake.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("INSUFFICIENT_ROLE", "Butuh admin"),
    );

    await expect(
      issuePenalty(USER, ORG, {
        employeeId: EMP_ID,
        severity: "ringan",
        points: 5,
        reason: "Terlambat",
      }),
    ).rejects.toThrow(OrgScopeError);
    expect(fake.requireOrgRole).toHaveBeenCalledWith(USER, ORG, "admin");
    expect(fake.queries).toHaveLength(0);
  });

  it("rejects empty employeeId and invalid penalty inputs with PenaltyValidationError", async () => {
    await expect(
      issuePenalty(USER, ORG, {
        employeeId: "   ",
        severity: "ringan",
        points: 5,
        reason: "Terlambat",
      }),
    ).rejects.toThrow(PenaltyValidationError);

    await expect(
      issuePenalty(USER, ORG, {
        employeeId: EMP_ID,
        severity: "ringan",
        points: 0,
        reason: "Terlambat",
      }),
    ).rejects.toThrow(PenaltyValidationError);

    expect(fake.queries).toHaveLength(0);
  });

  it("throws NotFoundError when target employee does not exist in org", async () => {
    fake.rows.push([]);

    await expect(
      issuePenalty(USER, ORG, {
        employeeId: EMP_ID,
        severity: "sedang",
        points: 10,
        reason: "Mangkir",
      }),
    ).rejects.toThrow(NotFoundError);
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });

  it("inserts penalty and records audit inside one transaction, then sends best-effort WA", async () => {
    const saved = {
      id: "pen-1",
      orgId: ORG,
      employeeId: EMP_ID,
      severity: "berat" as const,
      points: 25,
      reason: "Pelanggaran SOP",
      note: "SP-1",
      issuedBy: USER,
      issuedAt: new Date("2026-11-15T05:00:00Z"),
      createdAt: new Date("2026-11-15T05:00:00Z"),
    };
    fake.rows.push([{ id: EMP_ID }], [saved]);
    fake.sendWaNotify.mockRejectedValueOnce(new Error("WA offline"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await issuePenalty(USER, ORG, {
      employeeId: EMP_ID,
      severity: "berat",
      points: 25,
      reason: "  Pelanggaran SOP  ",
      note: " SP-1 ",
    });

    expect(res).toEqual(saved);
    expect(fake.queries.every((q) => q.via === "tx")).toBe(true);
    expect(fake.queries.map((q) => q.sql)).toEqual([
      expect.stringContaining('from "employees"'),
      expect.stringContaining('insert into "employee_penalties"'),
    ]);
    expect(fake.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        userId: USER,
        action: "penalty.issue",
        entity: "employee_penalty",
        entityId: "pen-1",
        metadata: { employeeId: EMP_ID, severity: "berat", points: 25 },
      }),
      fake.txToken,
    );
    expect(fake.sendWaNotify).toHaveBeenCalledWith(USER, ORG, {
      kind: "penalty_issued",
      employeeId: EMP_ID,
      severity: "berat",
      points: 25,
      reason: "Pelanggaran SOP",
    });
    warn.mockRestore();
  });
});

describe("listPenalties", () => {
  const row = (id: string, points: number) => ({
    penalty: {
      id,
      employeeId: EMP_ID,
      severity: "ringan" as const,
      points,
      reason: "Terlambat",
      note: null,
      issuedAt: new Date("2026-11-15T05:00:00Z"),
    },
    employeeName: "Ani",
    employeeNo: "EMP-001",
  });

  it("admin sees all org penalties without userId filter; member sees own only", async () => {
    fake.requireOrgRole.mockResolvedValueOnce({ role: "admin" });
    fake.rows.push([row("p1", 5), row("p2", 15)]);

    const all = await listPenalties(USER, ORG);
    expect(all.scope).toBe("all");
    expect(all.totalPoints).toBe(20);
    expect(all.truncated).toBe(false);
    expect(fake.queries[0].sql).not.toContain('"employees"."user_id"');

    fake.queries.length = 0;
    fake.requireOrgRole.mockResolvedValueOnce({ role: "member" });
    fake.rows.push([row("p1", 5)]);

    const own = await listPenalties(USER, ORG);
    expect(own.scope).toBe("own");
    expect(own.totalPoints).toBe(5);
    expect(fake.queries[0].sql).toContain('"employees"."user_id" =');
    expect(fake.queries[0].params).toContain(USER);
  });

  it("caps results at PENALTY_LIST_LIMIT and sets truncated when probe overflows", async () => {
    fake.requireOrgRole.mockResolvedValueOnce({ role: "admin" });
    fake.rows.push(
      Array.from({ length: PENALTY_LIST_LIMIT + 1 }, (_, i) =>
        row(`p-${i}`, 1),
      ),
    );

    const res = await listPenalties(USER, ORG);
    expect(res.truncated).toBe(true);
    expect(res.rows).toHaveLength(PENALTY_LIST_LIMIT);
    expect(res.totalPoints).toBe(PENALTY_LIST_LIMIT);
  });
});
