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

import { OrgScopeError } from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";
import { getOpenTimer, startTimer, stopTimer } from "@/lib/timesheet/service";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const TASK = "33333333-3333-4333-8333-333333333333";
const PROJECT = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockReset();
  fake.requireOrgRole.mockResolvedValue({ role: "member" });
  fake.recordAudit.mockReset();
  fake.recordAudit.mockResolvedValue({});
});

describe("timesheet service", () => {
  it("startTimer throws ValidationError (not OrgScopeError) when another timer is open", async () => {
    fake.rows.push(
      [{ id: TASK, orgId: ORG }], // requireTask
      [{ id: TASK }], // lock task
      [{ id: USER }], // lock user
      [{ id: "ts-open", orgId: ORG, taskId: TASK, userId: USER }], // existing open timer
    );

    const err = await startTimer(USER, ORG, TASK).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err).not.toBeInstanceOf(OrgScopeError);
    expect(err.message).toMatch(/timer yang berjalan/);
  });

  it("stopTimer throws ValidationError (not OrgScopeError) when open timer is in another org", async () => {
    fake.rows.push([
      {
        id: "ts-open",
        orgId: OTHER_ORG,
        taskId: TASK,
        userId: USER,
        startedAt: new Date("2026-12-04T01:00:00Z"),
        endedAt: null,
      },
    ]);

    const err = await stopTimer(USER, ORG).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err).not.toBeInstanceOf(OrgScopeError);
    expect(err.message).toMatch(/organisasi lain/);
  });

  it("getOpenTimer checks member role and returns org-scoped open timer with task info", async () => {
    const startedAt = new Date("2026-12-04T02:00:00Z");
    fake.rows.push([
      {
        id: "ts-1",
        taskId: TASK,
        taskTitle: "Implement auth",
        projectId: PROJECT,
        startedAt,
      },
    ]);

    const timer = await getOpenTimer(USER, ORG);
    expect(fake.requireOrgRole).toHaveBeenCalledWith(USER, ORG, "member");
    expect(timer).toEqual({
      id: "ts-1",
      taskId: TASK,
      taskTitle: "Implement auth",
      projectId: PROJECT,
      startedAt,
    });
    expect(fake.queries[0].sql).toMatch(/inner join "tasks"/i);
    expect(fake.queries[0].params).toEqual([ORG, USER, 1]);

    fake.rows.push([]);
    await expect(getOpenTimer(USER, ORG)).resolves.toBeNull();
  });
});
