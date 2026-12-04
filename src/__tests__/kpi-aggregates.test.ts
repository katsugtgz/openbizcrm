import { describe, it, expect, vi, beforeEach } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import { attendances } from "@/db/schema";

/**
 * Aggregate queries for the KPI figures. Without a database: drizzle.mock()
 * still builds real SQL, the session is replaced so it records the query and
 * answers with fake rows. What is pinned: single-organisation scope, status
 * filters, and the role check, none of which page tests can see (the repo is
 * mocked there).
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

import { getInvoiceStats } from "@/lib/invoicing/service";
import {
  countPendingLeaves,
  getLeaveState,
  listLeaveRequests,
} from "@/lib/leave/repo";
import { getDealStats } from "@/lib/repos/crm-repo";
import { countPresentToday, getEmployeeStats } from "@/lib/repos/hrm-repo";
import { countActiveProjects, countProjects } from "@/lib/repos/project-repo";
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
    ["getInvoiceStats", () => getInvoiceStats(ORG)],
    ["countActiveProjects", () => countActiveProjects(ORG)],
    ["countProjects", () => countProjects(ORG)],
    ["countPendingLeaves", () => countPendingLeaves(SELF, ORG)],
  ])("%s runs one query scoped to the organisation", async (_name, run) => {
    await run();

    const { sql, params } = onlyQuery();
    const orgParam = /"org_id" = \$(\d+)/.exec(sql);
    expect(orgParam).not.toBeNull();
    expect(params[Number(orgParam![1]) - 1]).toBe(ORG);
  });

  it.each([
    ["countPendingLeaves", () => countPendingLeaves(SELF, ORG)],
    ["listLeaveRequests", () => listLeaveRequests(SELF, ORG)],
  ])(
    "%s reads approval state from the same organisation only",
    async (_name, run) => {
      await run();

      // The org condition must sit in the ON join, not WHERE: rows without an
      // approval state (left join NULL) still count as pending.
      const { sql, params } = onlyQuery();
      const join = sql.slice(sql.indexOf("left join"), sql.indexOf(" where "));
      const orgParam = /"approval_requests"\."organization_id" = \$(\d+)/.exec(
        join,
      );
      expect(orgParam).not.toBeNull();
      expect(params[Number(orgParam![1]) - 1]).toBe(ORG);
    },
  );

  it("getLeaveState reads approval state from the same organisation only", async () => {
    const approvalId = "33333333-3333-4333-8333-333333333333";
    await getLeaveState(SELF, ORG, approvalId);

    const { sql, params } = onlyQuery();
    expect(sql).toContain('"approval_requests"."organization_id" = $2');
    // The third parameter is limit 1.
    expect(params.slice(0, 2)).toEqual([approvalId, ORG]);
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

    // Same as listLeaveRequests: without an approval state = pending. Both
    // conditions sit in the ON clause, so moving one to WHERE fails here.
    expect(onlyQuery().sql).toMatch(
      /left join "approval_requests" on \("approval_requests"\."id" = "leave_requests"\."approval_id" and "approval_requests"\."organization_id" = \$\d+\)/,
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

  it("countProjects counts projects of every status", async () => {
    fake.rows.push([{ n: 9 }]);
    await expect(countProjects(ORG)).resolves.toBe(9);

    expect(onlyQuery().params).toEqual([ORG]);
  });

  it("attendances has an index leading with organisation and date for the daily count", () => {
    // countPresentToday and listAttendances filter on org_id + date; without
    // an index leading with org_id Postgres scans every tenant's attendance.
    // index().on(...) stores the Column itself; drizzle types the list loosely.
    const columns = getTableConfig(attendances).indexes.map((idx) =>
      idx.config.columns.map((column) => (column as { name: string }).name),
    );
    expect(columns).toContainEqual(["org_id", "date"]);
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

  it("getInvoiceStats excludes draft and cancelled rows from both billed and paid", async () => {
    await getInvoiceStats(ORG);

    const { sql } = onlyQuery();
    expect(sql).toContain(
      `coalesce(sum("total") filter (where "status" in ('sent', 'overdue', 'paid')), 0)::float8`,
    );
    expect(sql).toContain(
      `coalesce(sum("paid_amount") filter (where "status" in ('sent', 'overdue', 'paid')), 0)::float8`,
    );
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
