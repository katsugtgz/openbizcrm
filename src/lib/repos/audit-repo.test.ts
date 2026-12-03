import { beforeEach, describe, expect, it, vi } from "vitest";
import { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

/**
 * recordAuditBatch without a database. The handle is a fake query builder:
 * a membership read answers fake.membership and every INSERT statement
 * records its rows, so a test sees how many statements ran and what each
 * one carries. A createdAt expression is rendered as the text and the
 * parameters the database receives.
 */

type Row = Record<string, unknown>;

const fake = vi.hoisted(() => ({
  membership: [] as { id: string }[],
  selects: 0,
  /** Rows of every INSERT statement, in statement order. */
  inserts: [] as Row[][],
}));

vi.mock("@/db", () => ({ db: {} }));

import { recordAuditBatch, type AuditTx } from "./audit-repo";

type Input = Parameters<typeof recordAuditBatch>[0][number];

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

const handle = () => {
  const read = () => {
    const chain = {
      where: () => chain,
      limit: () => chain,
      then: (done: (rows: unknown[]) => unknown) =>
        Promise.resolve(fake.membership).then(done),
    };
    return chain;
  };
  return {
    select: () => {
      fake.selects += 1;
      return { from: read };
    },
    insert: () => ({
      values: (rows: Row[]) => ({
        returning: async () => {
          fake.inserts.push(rows);
          return rows;
        },
      }),
    }),
  } as unknown as AuditTx;
};

const inputs = (count: number): Input[] =>
  Array.from({ length: count }, (_, at) => ({
    orgId: ORG,
    userId: USER,
    action: "task.create",
    entity: "task",
    entityId: `task-${at}`,
    metadata: { title: `Tugas ${at}` },
  }));

const dialect = new PgDialect();
// What the database receives for a createdAt value: an expression becomes
// its SQL text and parameters, anything else its JavaScript value.
const createdAtSql = (row: Row) => {
  if (!(row.createdAt instanceof SQL)) {
    return { sql: String(row.createdAt), params: [] };
  }
  const { sql: text, params } = dialect.sqlToQuery(row.createdAt);
  return { sql: text, params };
};
const offsetMs = (row: Row) => createdAtSql(row).params[0];

const expectNoQuery = () => {
  expect(fake.selects).toBe(0);
  expect(fake.inserts).toEqual([]);
};

beforeEach(() => {
  fake.membership = [{ id: "membership-1" }];
  fake.selects = 0;
  fake.inserts = [];
});

describe("recordAuditBatch", () => {
  it("returns no rows and runs no query for empty input", async () => {
    await expect(recordAuditBatch([], handle())).resolves.toEqual([]);
    expectNoQuery();
  });

  it.each([
    ["another organisation", { orgId: OTHER }],
    ["another user", { userId: OTHER }],
  ])("rejects a batch that mixes %s before any query", async (_case, odd) => {
    const batch = inputs(3);
    batch[1] = { ...batch[1], ...odd };

    await expect(recordAuditBatch(batch, handle())).rejects.toMatchObject({
      name: "OrgScopeError",
      code: "NO_MEMBERSHIP",
      message: "Satu batch audit wajib satu organisasi dan satu pengguna.",
    });
    expectNoQuery();
  });

  it("rejects a user who is not a member of the organisation and writes nothing", async () => {
    fake.membership = [];

    await expect(recordAuditBatch(inputs(2), handle())).rejects.toMatchObject(
      {
        name: "OrgScopeError",
        code: "NO_MEMBERSHIP",
        message: "Pengguna bukan anggota organisasi ini.",
      },
    );
    expect(fake.selects).toBe(1);
    expect(fake.inserts).toEqual([]);
  });

  it("inserts one statement with every row and returns them in input order", async () => {
    const batch = inputs(2);
    batch[1] = { orgId: ORG, userId: USER, action: "task.create" };

    const logs = await recordAuditBatch(batch, handle());

    expect(fake.selects).toBe(1);
    expect(fake.inserts).toHaveLength(1);
    const rows = fake.inserts[0].map((row) => ({ ...row, createdAt: undefined }));
    expect(rows).toEqual([
      {
        orgId: ORG,
        userId: USER,
        action: "task.create",
        entity: "task",
        entityId: "task-0",
        metadata: { title: "Tugas 0" },
        createdAt: undefined,
      },
      {
        orgId: ORG,
        userId: USER,
        action: "task.create",
        entity: null,
        entityId: null,
        metadata: null,
        createdAt: undefined,
      },
    ]);
    expect(logs.map((log) => log.entityId)).toEqual(["task-0", null]);
  });

  it("splits a large batch into inserts of at most 1000 rows on the same handle", async () => {
    const logs = await recordAuditBatch(inputs(2500), handle());

    expect(fake.selects).toBe(1);
    expect(fake.inserts.map((rows) => rows.length)).toEqual([1000, 1000, 500]);
    const ids = fake.inserts.flat().map((row) => row.entityId);
    expect([ids[0], ids[999], ids[1000], ids[2499]]).toEqual([
      "task-0",
      "task-999",
      "task-1000",
      "task-2499",
    ]);
    expect(logs).toHaveLength(2500);
  });

  it("stamps createdAt from the database clock, one millisecond per row", async () => {
    await recordAuditBatch(inputs(3), handle());

    expect(fake.inserts[0].map(createdAtSql)).toEqual([
      { sql: "now() + ($1 * interval '1 millisecond')", params: [0] },
      { sql: "now() + ($1 * interval '1 millisecond')", params: [1] },
      { sql: "now() + ($1 * interval '1 millisecond')", params: [2] },
    ]);
  });

  it("keeps the createdAt offset rising across insert boundaries", async () => {
    await recordAuditBatch(inputs(2500), handle());

    const offsets = fake.inserts.flat().map(offsetMs);
    expect([
      offsets[0],
      offsets[999],
      offsets[1000],
      offsets[1999],
      offsets[2000],
      offsets[2499],
    ]).toEqual([0, 999, 1000, 1999, 2000, 2499]);
    expect(new Set(offsets).size).toBe(2500);
  });
});
