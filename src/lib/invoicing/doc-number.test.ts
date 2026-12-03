import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { InvoiceError, nextDocNumber } from "./service";

// Unit murni: nextDocNumber menerima kunci allowlist saja. Nama tabel + kolom
// masuk query sebagai literal dari allowlist (sql.raw("...")), bukan masukan
// pemanggil, dan exec.execute tidak boleh dipanggil untuk kunci tak dikenal.
// exec di-fake — tanpa DB.
type Exec = Parameters<typeof nextDocNumber>[0];
type Table = Parameters<typeof nextDocNumber>[2];

function fakeExec(maxseq: number): { exec: Exec; queries: SQL[] } {
  const queries: SQL[] = [];
  const exec = {
    execute: (query: SQL) => {
      queries.push(query);
      return Promise.resolve([{ maxseq }]);
    },
  } as unknown as Exec;
  return { exec, queries };
}

const rendered = (query: SQL) => new PgDialect().sqlToQuery(query);

// Teks query untuk faktur, sama seperti sebelum allowlist (nama tabel + kolom
// langsung di teks, nilai sebagai parameter).
const INVOICE_SQL = `
    SELECT coalesce(max((regexp_replace(invoice_number, $1, ''))::int), 0) AS maxseq
    FROM invoices
    WHERE org_id = $2 AND invoice_number ~ $3
  `;

describe("nextDocNumber — allowlist identifier (tabel, kolom)", () => {
  it("invoices: query jalan, nomor = maxseq + 1", async () => {
    const { exec, queries } = fakeExec(4);
    await expect(nextDocNumber(exec, "org-1", "invoices", "INV")).resolves.toBe(
      "INV-005",
    );
    expect(queries).toHaveLength(1);
  });

  it("invoices: query dan parameter sama seperti sebelum allowlist", async () => {
    const { exec, queries } = fakeExec(4);
    await nextDocNumber(exec, "org-1", "invoices", "INV");
    expect(rendered(queries[0])).toMatchObject({
      sql: INVOICE_SQL,
      params: ["INV-", "org-1", "^INV-[0-9]+$"],
    });
  });

  it("pos_sales juga terdaftar, memakai kolom sale_number", async () => {
    const { exec, queries } = fakeExec(0);
    await expect(
      nextDocNumber(exec, "org-1", "pos_sales", "SLS"),
    ).resolves.toBe("SLS-001");
    expect(rendered(queries[0])).toMatchObject({
      sql: expect.stringMatching(/^ +FROM pos_sales$/m),
      params: ["SLS-", "org-1", "^SLS-[0-9]+$"],
    });
    expect(rendered(queries[0]).sql).toContain("sale_number");
  });

  // POS checkout uses this function: receipt number = pad 3 digits up to
  // 999, then still unique and not truncated, same as the old inline query.
  it.each([
    [41, "SLS-042"],
    [998, "SLS-999"],
    [999, "SLS-1000"],
  ])("pos_sales: maxseq %i => %s", async (maxseq, expected) => {
    const { exec } = fakeExec(maxseq);
    await expect(
      nextDocNumber(exec, "org-1", "pos_sales", "SLS"),
    ).resolves.toBe(expected);
  });

  it.each([
    "pg_class",
    "constructor",
    "__proto__",
    "toString",
    "invoices; DROP TABLE invoices; --",
    "",
  ])("tabel %j tak dikenal: throw sebelum SQL", async (table) => {
    const { exec, queries } = fakeExec(4);
    await expect(
      nextDocNumber(exec, "org-1", table as Table, "INV"),
    ).rejects.toThrow(InvoiceError);
    expect(queries).toHaveLength(0);
  });
});
