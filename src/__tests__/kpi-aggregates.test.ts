import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Query agregat angka KPI. Tanpa database: drizzle.mock() tetap membangun
 * SQL asli, session diganti agar mencatat query dan menjawab baris palsu.
 * Yang dikunci: cakupan satu organisasi, filter status, dan pemeriksaan
 * peran — hal yang tidak terlihat dari uji halaman (repo di-mock di sana).
 */
type Query = { sql: string; params: unknown[] };

const fake = vi.hoisted(() => ({
  queries: [] as Query[],
  rows: [] as unknown[][],
  requireOrgRole: vi.fn(),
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
  return { db };
});
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: fake.requireOrgRole,
}));

import { countPendingLeaves } from "@/lib/leave/repo";
import { getDealStats } from "@/lib/repos/crm-repo";
import { countPresentToday, getEmployeeStats } from "@/lib/repos/hrm-repo";
import { countActiveProjects } from "@/lib/repos/project-repo";
import { listAnnouncements } from "@/lib/review/service";

const SELF = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";

const onlyQuery = () => {
  expect(fake.queries).toHaveLength(1);
  return fake.queries[0];
};

beforeEach(() => {
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockReset();
  fake.requireOrgRole.mockResolvedValue({ role: "member" });
});

describe("KPI aggregates", () => {
  it.each([
    ["getEmployeeStats", () => getEmployeeStats(ORG)],
    ["countPresentToday", () => countPresentToday(ORG, "2026-12-02")],
    ["getDealStats", () => getDealStats(ORG)],
    ["countActiveProjects", () => countActiveProjects(ORG)],
    ["countPendingLeaves", () => countPendingLeaves(SELF, ORG)],
  ])("%s runs one query scoped to the organisation", async (_name, run) => {
    await run();

    const { sql, params } = onlyQuery();
    expect(sql).toMatch(/where \(?.*"org_id" = \$1/);
    expect(params[0]).toBe(ORG);
  });

  it("countPendingLeaves checks the member role before counting", async () => {
    fake.requireOrgRole.mockRejectedValue(new Error("NO_MEMBERSHIP"));

    await expect(countPendingLeaves(SELF, ORG)).rejects.toThrow(
      "NO_MEMBERSHIP",
    );

    expect(fake.requireOrgRole).toHaveBeenCalledWith(SELF, ORG, "member");
    expect(fake.queries).toHaveLength(0);
  });

  it("countPendingLeaves counts rows without an approval state as pending", async () => {
    fake.rows.push([{ n: 7 }]);
    await expect(countPendingLeaves(SELF, ORG)).resolves.toBe(7);

    // Sama seperti listLeaveRequests: tanpa state approval = pending.
    expect(onlyQuery().sql).toContain(
      `left join "approval_requests" on "approval_requests"."id" = "leave_requests"."approval_id"`,
    );
    expect(onlyQuery().sql).toContain(
      `coalesce("approval_requests"."state"->>'status', 'pending') = 'pending'`,
    );
  });

  it("countActiveProjects counts status active only", async () => {
    fake.rows.push([{ n: 4 }]);
    await expect(countActiveProjects(ORG)).resolves.toBe(4);

    expect(onlyQuery().params).toEqual([ORG, "active"]);
  });

  it("countPresentToday counts on-time, late and WFH attendance for that date", async () => {
    fake.rows.push([{ n: 321 }]);
    await expect(countPresentToday(ORG, "2026-12-02")).resolves.toBe(321);

    expect(onlyQuery().params).toEqual([
      ORG,
      "2026-12-02",
      "ontime",
      "late",
      "wfh",
    ]);
  });

  it("getEmployeeStats derives inactive from total minus active", async () => {
    fake.rows.push([{ total: 743, active: 700 }]);
    await expect(getEmployeeStats(ORG)).resolves.toEqual({
      total: 743,
      active: 700,
      inactive: 43,
    });
  });

  it("getDealStats reports every deal status, zero when a status has no deal", async () => {
    fake.rows.push([
      { status: "won", count: 80, value: 100_000_000 },
      { status: "open", count: 640, value: 900_000_000 },
    ]);
    await expect(getDealStats(ORG)).resolves.toEqual({
      open: { count: 640, value: 900_000_000 },
      won: { count: 80, value: 100_000_000 },
      lost: { count: 0, value: 0 },
    });
  });
});

describe("listAnnouncements", () => {
  it("keeps reading the whole history when no limit is given", async () => {
    await listAnnouncements(ORG);

    expect(onlyQuery().sql).not.toMatch(/limit/i);
  });

  it("reads only the newest items when a limit is given", async () => {
    await listAnnouncements(ORG, { limit: 6 });

    const { sql, params } = onlyQuery();
    expect(sql).toMatch(
      /order by "announcements"."created_at" desc limit \$2$/,
    );
    expect(params).toEqual([ORG, 6]);
  });
});
