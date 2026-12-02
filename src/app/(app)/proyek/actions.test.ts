import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * generateTodayAction without a database. The transaction is faked with a
 * journal: rows written through tx are committed only when the transaction
 * callback finishes without an error, rows written through db commit at
 * once. A row without an explicit createdAt gets one shared timestamp, like
 * now() inside one transaction, so a history sorted by createdAt ties.
 */

type Row = Record<string, unknown>;
type Journal = Record<string, Row[]>;

const fake = vi.hoisted(() => ({
  sessionUser: {
    id: "seed-owner-1",
    email: "owner@contoh.co.id",
    sessionId: "fake-session",
  },
  ids: {
    userId: "22222222-2222-4222-8222-222222222222",
    orgId: "11111111-1111-4111-8111-111111111111",
  },
  templates: [
    { name: "Cek stok", description: null, priority: "low" },
    { name: "Kirim invoice", description: "bulanan", priority: "medium" },
  ],
  existingTitles: [] as string[],
  auditInsertFails: false,
  committed: { tasks: [], audit_logs: [] } as Journal,
}));

vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  type Table = Parameters<typeof getTableName>[0];
  const NOW = new Date("2026-12-02T03:00:00.000Z");
  let staged: Journal | null = null;
  let seq = 0;

  // Reads answer per table. On tasks, a { maxPos } projection is the
  // position aggregate; any other projection lists today's daily tasks.
  const answer = (name: string, projection: Record<string, unknown>) => {
    if (name === "task_templates") return fake.templates;
    if (name === "tasks") {
      return "maxPos" in projection
        ? [{ maxPos: null }]
        : fake.existingTitles.map((title) => ({ title }));
    }
    if (name === "org_memberships") return [{ id: "m1", role: "member" }];
    return [{ id: PROJECT }]; // projects: row lock + assertProjectInOrg
  };

  const read =
    (projection: Record<string, unknown> = {}) =>
    (table: Table) => {
      const rows = answer(getTableName(table), projection);
      const chain = {
        where: () => chain,
        orderBy: () => chain,
        limit: () => chain,
        for: () => chain,
        then: (done: (value: unknown) => unknown) =>
          Promise.resolve(rows).then(done),
      };
      return chain;
    };

  const write = (table: Table, value: Row | Row[]) => {
    const name = getTableName(table);
    const statement = {
      onConflictDoNothing: () => statement,
      returning: async () => {
        if (name === "audit_logs" && fake.auditInsertFails) {
          throw new Error("audit_logs tidak bisa ditulis");
        }
        const rows = (Array.isArray(value) ? value : [value]).map((row) => ({
          id: `${name}-${++seq}`,
          createdAt: NOW,
          ...row,
        }));
        (staged ?? fake.committed)[name].push(...rows);
        return rows;
      },
    };
    return statement;
  };

  const executor = () => ({
    select: (projection: Record<string, unknown> = {}) => ({
      from: read(projection),
    }),
    insert: (table: Table) => ({
      values: (value: Row | Row[]) => write(table, value),
    }),
  });

  return {
    db: {
      ...executor(),
      transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        const journal: Journal = { tasks: [], audit_logs: [] };
        staged = journal;
        try {
          const result = await run(executor());
          for (const [name, rows] of Object.entries(journal)) {
            fake.committed[name].push(...rows);
          }
          return result;
        } finally {
          staged = null;
        }
      },
    },
  };
});

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  session: { getSession: async () => fake.sessionUser },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: async () => fake.ids,
}));

import { generateTodayAction } from "./actions";

const PROJECT = "33333333-3333-4333-8333-333333333333";

const committed = () => fake.committed;

beforeEach(() => {
  fake.existingTitles = [];
  fake.auditInsertFails = false;
  fake.committed = { tasks: [], audit_logs: [] };
});

describe("generateTodayAction", () => {
  it("creates one task per template and reports the count", async () => {
    await expect(generateTodayAction(PROJECT)).resolves.toEqual({
      ok: true,
      created: 2,
    });
    expect(committed().tasks.map((t) => t.title)).toEqual([
      "Cek stok",
      "Kirim invoice",
    ]);
    expect(committed().tasks.map((t) => t.position)).toEqual([0, 1]);
  });

  it("writes one audit per new task, createdAt rising with task order", async () => {
    await generateTodayAction(PROJECT);
    const audits = committed().audit_logs;
    const tasks = committed().tasks;
    expect(audits.map((a) => a.entityId)).toEqual(tasks.map((t) => t.id));
    expect(audits.map((a) => a.metadata)).toEqual([
      { projectId: PROJECT, title: "Cek stok", daily: true },
      { projectId: PROJECT, title: "Kirim invoice", daily: true },
    ]);
    const times = audits.map((a) => a.createdAt as Date);
    expect(times[1].getTime()).toBeGreaterThan(times[0].getTime());
  });

  it("rolls the new tasks back when an audit row cannot be written", async () => {
    fake.auditInsertFails = true;
    await expect(generateTodayAction(PROJECT)).resolves.toEqual({
      ok: false,
      created: 0,
      error: "audit_logs tidak bisa ditulis",
    });
    expect(committed()).toEqual({ tasks: [], audit_logs: [] });
  });

  it("writes nothing when every template is already a task today", async () => {
    fake.existingTitles = ["Cek stok", "Kirim invoice"];
    await expect(generateTodayAction(PROJECT)).resolves.toEqual({
      ok: true,
      created: 0,
    });
    expect(committed()).toEqual({ tasks: [], audit_logs: [] });
  });
});
