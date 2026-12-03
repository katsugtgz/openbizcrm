import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * generateTodayAction without a database. The transaction is faked with a
 * journal: rows written through tx are committed only when the transaction
 * callback finishes without an error, rows written through db commit at
 * once, and every insert call adds its rows to the store. A row without an
 * explicit createdAt gets one shared timestamp, like now() inside one
 * transaction. A createdAt the code sends as an SQL expression is resolved
 * by the fake database clock.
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
  // Highest position among the project's todo tasks; null = none yet.
  maxPos: null as number | null,
  // Titles the daily-task unique index already holds when the insert runs,
  // as after a concurrent request: ON CONFLICT DO NOTHING returns no row.
  conflictingTitles: [] as string[],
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
  // A read of any other table is a gap in the fake, so it fails loudly.
  const answer = (name: string, projection: Record<string, unknown>) => {
    if (name === "task_templates") return fake.templates;
    if (name === "tasks") {
      return "maxPos" in projection
        ? [{ maxPos: fake.maxPos }]
        : fake.existingTitles.map((title) => ({ title }));
    }
    if (name === "org_memberships") return [{ id: "m1", role: "member" }];
    if (name === "projects") return [{ id: PROJECT }]; // row lock + assertProjectInOrg
    throw new Error(`fake db: unexpected read on ${name}`);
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

  // createdAt of an inserted row: the row's own value, else now(). A value
  // that is not a Date is the SQL expression now() + (<n> * interval
  // '1 millisecond'); the fake database reads n off the SQL object, where
  // a bound number sits as a plain chunk.
  const createdAtOf = (row: Row) => {
    const { createdAt } = row;
    if (createdAt === undefined) return NOW;
    if (createdAt instanceof Date) return createdAt;
    const n = (createdAt as { queryChunks: unknown[] }).queryChunks.find(
      (chunk) => typeof chunk === "number",
    ) as number;
    return new Date(NOW.getTime() + n);
  };

  const write = (table: Table, value: Row | Row[]) => {
    const name = getTableName(table);
    let doNothing = false;
    const statement = {
      onConflictDoNothing: () => {
        doNothing = true;
        return statement;
      },
      returning: async () => {
        if (name === "audit_logs" && fake.auditInsertFails) {
          throw new Error("audit_logs tidak bisa ditulis");
        }
        const rows = (Array.isArray(value) ? value : [value]).flatMap((row) => {
          // ON CONFLICT DO NOTHING on a title the unique index already
          // holds inserts nothing and returns no row.
          if (
            doNothing &&
            fake.conflictingTitles.includes(row.title as string)
          ) {
            return [];
          }
          return [
            { ...row, id: `${name}-${++seq}`, createdAt: createdAtOf(row) },
          ];
        });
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
  fake.maxPos = null;
  fake.conflictingTitles = [];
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

  it("starts new tasks after the highest todo position", async () => {
    fake.maxPos = 4;
    await generateTodayAction(PROJECT);
    expect(committed().tasks.map((t) => t.position)).toEqual([5, 6]);
  });

  it("counts and audits only the task whose insert returned a row when a title is already taken", async () => {
    fake.conflictingTitles = ["Cek stok"];
    await expect(generateTodayAction(PROJECT)).resolves.toEqual({
      ok: true,
      created: 1,
    });
    const tasks = committed().tasks;
    expect(tasks.map((t) => [t.title, t.position])).toEqual([
      ["Kirim invoice", 0],
    ]);
    const audits = committed().audit_logs;
    expect(audits.map((a) => a.entityId)).toEqual([tasks[0].id]);
    expect(audits.map((a) => a.metadata)).toEqual([
      { projectId: PROJECT, title: "Kirim invoice", daily: true },
    ]);
  });
});
