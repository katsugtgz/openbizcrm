import { beforeEach, describe, expect, it, vi } from "vitest";
import { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

/**
 * Enqueue paths without a database. The transaction handle is a fake query
 * builder: the advisory lock and the session read answer a connected
 * session, and every statement records what ran and in which order. A
 * createdAt expression is rendered as the text and parameters the database
 * receives.
 */

type Row = Record<string, unknown>;

const fake = vi.hoisted(() => {
  const order: string[] = [];
  const inserts: Row[][] = [];
  const session = { id: "session-1", status: "connected" };
  const chain = {
    where: () => chain,
    limit: () => chain,
    for: async () => [session],
  };
  const tx = {
    execute: async () => {
      order.push("lock");
    },
    select: () => {
      order.push("session");
      return { from: () => chain };
    },
    insert: () => ({
      values: (rows: Row | Row[]) => ({
        returning: async () => {
          const list = Array.isArray(rows) ? rows : [rows];
          order.push("insert");
          inserts.push(list);
          return list;
        },
      }),
    }),
  };
  return { order, inserts, tx };
});

vi.mock("@/db", () => ({
  db: {
    transaction: (run: (tx: unknown) => Promise<unknown>) => run(fake.tx),
  },
}));
vi.mock("@/lib/org-scope", () => ({
  requireOrgRole: vi.fn(async () => ({ role: "member" as const })),
}));
vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: vi.fn(async () => ({})),
}));

import { enqueueWhatsappBatch, enqueueWhatsappMessage } from "./service";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

const dialect = new PgDialect();
// What the database receives for a createdAt value: an expression becomes
// its SQL text and parameters, anything else its JavaScript value.
const createdAtSql = (row: Row) => {
  if (!(row.createdAt instanceof SQL)) {
    return { sql: String(row.createdAt), params: [] };
  }
  const { sql, params } = dialect.sqlToQuery(row.createdAt);
  return { sql, params };
};

beforeEach(() => {
  fake.order.length = 0;
  fake.inserts.length = 0;
});

describe("enqueue created_at", () => {
  it("stamps single and batch rows from clock_timestamp() read after the queue lock", async () => {
    await enqueueWhatsappMessage(USER, ORG, {
      phone: "+6281",
      message: "satu",
    });
    await enqueueWhatsappBatch(
      USER,
      ORG,
      [
        { phone: "+6282", message: "dua" },
        { phone: "+6283", message: "tiga" },
      ],
      { action: "whatsapp.batch.test", metadata: {} },
    );

    // now() is the transaction start time, taken before the lock, so rows
    // of two contending enqueues can sort opposite to the lock order.
    expect(fake.inserts.flat().map(createdAtSql)).toEqual([
      { sql: "clock_timestamp()", params: [] },
      {
        sql: "clock_timestamp() + $1 * interval '1 microsecond'",
        params: [0],
      },
      {
        sql: "clock_timestamp() + $1 * interval '1 microsecond'",
        params: [1],
      },
    ]);
    // The clock is read at INSERT time: every INSERT follows its own lock.
    expect(fake.order).toEqual([
      "lock",
      "session",
      "insert",
      "lock",
      "session",
      "insert",
    ]);
  });

  it("enforces 4096-char message length cap and 128-char dedupeKey cap", async () => {
    await expect(
      enqueueWhatsappMessage(USER, ORG, {
        phone: "+6281",
        message: "x".repeat(4097),
      }),
    ).rejects.toThrow("4096");
    await expect(
      enqueueWhatsappBatch(
        USER,
        ORG,
        [{ phone: "+6281", message: "x".repeat(4097) }],
        { action: "whatsapp.batch.test", metadata: {} },
      ),
    ).rejects.toThrow("4096");
    await expect(
      enqueueWhatsappMessage(USER, ORG, {
        phone: "+6281",
        message: "ok",
        dedupeKey: "k".repeat(129),
      }),
    ).rejects.toThrow("128");
  });
});
