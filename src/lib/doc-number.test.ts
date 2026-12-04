import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { DbExecutor } from "@/db";
import {
  DocNumberError,
  nextDocNumber,
  type DocNumberSource,
} from "./doc-number";

function fakeExec(result: unknown) {
  const queries: SQL[] = [];
  const execute = vi.fn(async (query: SQL) => {
    queries.push(query);
    return result;
  });
  return {
    exec: { execute } as unknown as DbExecutor,
    execute,
    queries,
  };
}

const dialect = new PgDialect();
const render = (query: SQL) => dialect.sqlToQuery(query);

describe("nextDocNumber", () => {
  it.each([
    ["invoices", "INV", "invoices", "invoice_number"],
    ["pos_sales", "SLS", "pos_sales", "sale_number"],
    ["projects", "PRJ", "projects", "code"],
  ] as const)(
    "queries allowlisted source %s (%s) with parameterized orgId and pattern",
    async (source, prefix, tableName, columnName) => {
      const { exec, queries } = fakeExec([{ maxseq: 4 }]);
      await expect(
        nextDocNumber(exec, "org-1", source, prefix),
      ).resolves.toBe(`${prefix}-005`);
      expect(queries).toHaveLength(1);

      const { sql, params } = render(queries[0]);
      expect(sql).toContain(tableName);
      expect(sql).toContain(columnName);
      expect(params).toContain("org-1");
      expect(params).toContain(`^${prefix}-[0-9]+$`);
    },
  );

  it.each([
    [0, "SLS-001"],
    [41, "SLS-042"],
    [998, "SLS-999"],
    [999, "SLS-1000"],
  ])("formats sequence %i as %s without truncating above 999", async (maxseq, expected) => {
    const { exec } = fakeExec([{ maxseq }]);
    await expect(
      nextDocNumber(exec, "org-1", "pos_sales", "SLS"),
    ).resolves.toBe(expected);
  });

  it("supports both postgres-js array and Neon { rows } shapes, empty rows, and string maxseq", async () => {
    const neon = fakeExec({ rows: [{ maxseq: 4 }] });
    await expect(
      nextDocNumber(neon.exec, "org-1", "invoices", "INV"),
    ).resolves.toBe("INV-005");

    const emptyPg = fakeExec([]);
    await expect(
      nextDocNumber(emptyPg.exec, "org-1", "projects", "PRJ"),
    ).resolves.toBe("PRJ-001");

    const emptyNeon = fakeExec({ rows: [] });
    await expect(
      nextDocNumber(emptyNeon.exec, "org-1", "projects", "PRJ"),
    ).resolves.toBe("PRJ-001");

    const stringSeq = fakeExec({ rows: [{ maxseq: "9" }] });
    await expect(
      nextDocNumber(stringSeq.exec, "org-1", "invoices", "INV"),
    ).resolves.toBe("INV-010");
  });

  it.each([
    "pg_class",
    "constructor",
    "__proto__",
    "toString",
    "invoices; DROP TABLE invoices; --",
    "",
  ])("rejects unallowlisted source %j before hitting SQL", async (source) => {
    const { exec, execute } = fakeExec([{ maxseq: 4 }]);
    await expect(
      nextDocNumber(exec, "org-1", source as DocNumberSource, "INV"),
    ).rejects.toThrow(DocNumberError);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(["", "INV-", "INV.*", "bad prefix", "^INV"])(
    "rejects unsafe prefix %j before hitting SQL",
    async (prefix) => {
      const { exec, execute } = fakeExec([{ maxseq: 4 }]);
      await expect(
        nextDocNumber(exec, "org-1", "invoices", prefix),
      ).rejects.toThrow(DocNumberError);
      expect(execute).not.toHaveBeenCalled();
    },
  );
});
