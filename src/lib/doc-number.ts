import { sql } from "drizzle-orm";
import { executeRows, type DbExecutor } from "@/db";

export class DocNumberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocNumberError";
  }
}

/**
 * Allowlist tertutup sumber nomor dokumen. Nama tabel + kolom ditulis sebagai
 * literal di sini (bukan masukan pemanggil), jadi sql.raw tidak pernah
 * menerima nilai dinamis.
 */
const DOC_NUMBER_SOURCES = {
  invoices: { table: sql.raw("invoices"), column: sql.raw("invoice_number") },
  pos_sales: { table: sql.raw("pos_sales"), column: sql.raw("sale_number") },
  projects: { table: sql.raw("projects"), column: sql.raw("code") },
} as const;

export type DocNumberSource = keyof typeof DOC_NUMBER_SOURCES;

const PREFIX_RE = /^[A-Za-z0-9]+$/;

/**
 * Alokasikan nomor dokumen berurutan per org ("INV-001", "SLS-001", "PRJ-001"),
 * max suffix numerik + 1. Pemanggil wajib memegang advisory lock org di dalam
 * transaksi yang sama agar pembacaan + insert tidak bentrok konkuren.
 */
export async function nextDocNumber(
  exec: DbExecutor,
  orgId: string,
  source: DocNumberSource,
  prefix: string,
): Promise<string> {
  // hasOwn menolak kunci prototipe ("constructor" dsb.) yang bukan milik allowlist.
  if (!Object.hasOwn(DOC_NUMBER_SOURCES, source)) {
    throw new DocNumberError("Sumber nomor dokumen tidak valid.");
  }
  if (!PREFIX_RE.test(prefix)) {
    throw new DocNumberError("Prefix nomor dokumen tidak valid.");
  }
  const { table, column } = DOC_NUMBER_SOURCES[source];
  const prefixAnchor = `^${prefix}-`;
  const pattern = `^${prefix}-[0-9]+$`;
  const rows = await executeRows<{ maxseq: number | string }>(
    exec,
    sql`
      SELECT coalesce(max((regexp_replace(${column}, ${prefixAnchor}, ''))::int), 0) AS maxseq
      FROM ${table}
      WHERE org_id = ${orgId} AND ${column} ~ ${pattern}
    `,
  );
  const next = Number(rows[0]?.maxseq ?? 0) + 1;
  return `${prefix}-${String(next).padStart(3, "0")}`;
}
