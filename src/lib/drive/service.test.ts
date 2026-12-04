import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";

type TableName =
  | "org_memberships"
  | "audit_logs"
  | "drive_folders"
  | "drive_files";

type Row = Record<string, unknown>;

const dialect = new PgDialect();

function buildColumnMap(table: Parameters<typeof getTableConfig>[0]) {
  const cols = getTableColumns(table);
  const byDbCol = new Map<string, string>();
  for (const [tsKey, col] of Object.entries(cols)) {
    byDbCol.set(col.name, tsKey);
  }
  return byDbCol;
}

const TABLE_COLS: Record<TableName, Map<string, string>> = {
  org_memberships: buildColumnMap(schema.orgMemberships),
  audit_logs: buildColumnMap(schema.auditLogs),
  drive_folders: buildColumnMap(schema.driveFolders),
  drive_files: buildColumnMap(schema.driveFiles),
};

function stripOuterParens(s: string): string {
  const trimmed = s.trim();
  if (!trimmed.startsWith("(") || !trimmed.endsWith(")")) return trimmed;
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (depth === 0 && i < trimmed.length - 1) return trimmed;
  }
  return stripOuterParens(trimmed.slice(1, -1));
}

function splitTopLevel(s: string, op: "and" | "or"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;
  const token = ` ${op} `;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'") inQuote = !inQuote;
    if (inQuote) continue;
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (
      depth === 0 &&
      s.slice(i, i + token.length).toLowerCase() === token
    ) {
      parts.push(s.slice(start, i));
      start = i + token.length;
      i += token.length - 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

function toComparable(v: unknown): number | string | boolean | null {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
    const ms = Date.parse(v);
    if (!Number.isNaN(ms)) return ms;
  }
  if (v === null || v === undefined) return null;
  return v as number | string | boolean;
}

function evalPredicate(
  sqlText: string,
  params: unknown[],
  row: Row,
  colMap: Map<string, string>,
): boolean {
  const expr = stripOuterParens(sqlText);
  if (!expr) return true;

  const orParts = splitTopLevel(expr, "or");
  if (orParts.length > 1) {
    return orParts.some((p) => evalPredicate(p, params, row, colMap));
  }
  const andParts = splitTopLevel(expr, "and");
  if (andParts.length > 1) {
    return andParts.every((p) => evalPredicate(p, params, row, colMap));
  }

  const resolveCol = (colName: string) => row[colMap.get(colName) ?? colName];
  const paramAt = (idx: string) => params[Number(idx) - 1];

  let m = /^"[^"]+"\."([^"]+)"\s+is\s+not\s+null$/i.exec(expr);
  if (m) return resolveCol(m[1]) != null;

  m = /^"[^"]+"\."([^"]+)"\s+is\s+null$/i.exec(expr);
  if (m) return resolveCol(m[1]) == null;

  m = /^"[^"]+"\."([^"]+)"\s*=\s*\$(\d+)$/i.exec(expr);
  if (m) return toComparable(resolveCol(m[1])) === toComparable(paramAt(m[2]));

  m = /^"[^"]+"\."([^"]+)"\s*>\s*\$(\d+)$/i.exec(expr);
  if (m) {
    const l = toComparable(resolveCol(m[1]));
    const r = toComparable(paramAt(m[2]));
    return l !== null && r !== null && l > r;
  }

  m = /^"[^"]+"\."([^"]+)"\s*<\s*now\(\)$/i.exec(expr);
  if (m) {
    const l = toComparable(resolveCol(m[1]));
    return l !== null && (l as number) < Date.now();
  }

  m = /^"[^"]+"\."([^"]+)"\s+in\s+\(([^)]+)\)$/i.exec(expr);
  if (m) {
    const val = toComparable(resolveCol(m[1]));
    const ids = m[2]
      .split(",")
      .map((t) => toComparable(paramAt(t.trim().slice(1))));
    return ids.includes(val);
  }

  throw new Error(`Unsupported predicate in drive fake DB: ${expr}`);
}

const fakeDbState = vi.hoisted(() => ({
  tables: {
    org_memberships: [] as Row[],
    audit_logs: [] as Row[],
    drive_folders: [] as Row[],
    drive_files: [] as Row[],
  },
}));

function makeExecutor(tables: typeof fakeDbState.tables) {
  const exec = {
    async execute() {
      return [];
    },
    async transaction<T>(fn: (tx: never) => Promise<T>): Promise<T> {
      const snapshot = structuredClone(tables);
      try {
        return await fn(exec as never);
      } catch (err) {
        tables.org_memberships = snapshot.org_memberships;
        tables.audit_logs = snapshot.audit_logs;
        tables.drive_folders = snapshot.drive_folders;
        tables.drive_files = snapshot.drive_files;
        throw err;
      }
    },
    select(fields?: Record<string, unknown>) {
      return {
        from(table: Parameters<typeof getTableConfig>[0]) {
          const tableName = getTableConfig(table).name as TableName;
          const colMap = TABLE_COLS[tableName];
          let whereExpr: unknown;
          let orderExpr: unknown;
          let limitCount: number | undefined;

          const run = () => {
            let rows = [...tables[tableName]];
            if (whereExpr) {
              const { sql, params } = dialect.sqlToQuery(whereExpr as never);
              rows = rows.filter((r) => evalPredicate(sql, params, r, colMap));
            }
            if (fields && "used" in fields) {
              const sum = rows.reduce(
                (acc, r) => acc + Number(r.sizeBytes ?? 0),
                0,
              );
              return [{ used: sum }];
            }
            if (orderExpr) {
              const { sql } = dialect.sqlToQuery(orderExpr as never);
              const m = /"([^"]+)"\s+(asc|desc)/i.exec(sql);
              if (m) {
                const prop = colMap.get(m[1]) ?? m[1];
                const dir = m[2].toLowerCase() === "desc" ? -1 : 1;
                rows.sort(
                  (a, b) =>
                    String(a[prop] ?? "").localeCompare(String(b[prop] ?? "")) *
                    dir,
                );
              }
            }
            if (limitCount !== undefined) rows = rows.slice(0, limitCount);
            if (!fields) return rows;
            const cols = getTableColumns(table);
            return rows.map((r) => {
              const out: Row = {};
              for (const [alias, col] of Object.entries(fields)) {
                const match = Object.entries(cols).find(
                  ([, c]) => c === col,
                )?.[0];
                out[alias] = match ? r[match] : undefined;
              }
              return out;
            });
          };

          const builder = {
            where(expr: unknown) {
              whereExpr = expr;
              return builder;
            },
            orderBy(expr: unknown) {
              orderExpr = expr;
              return builder;
            },
            limit(n: number) {
              limitCount = n;
              return builder;
            },
            then(resolve: (v: unknown[]) => unknown) {
              return Promise.resolve(run()).then(resolve);
            },
          };
          return builder;
        },
      };
    },
    insert(table: Parameters<typeof getTableConfig>[0]) {
      const tableName = getTableConfig(table).name as TableName;
      return {
        values(raw: Row | Row[]) {
          const list = Array.isArray(raw) ? raw : [raw];
          const inserted = list.map((v) => {
            const now = new Date();
            const base: Row =
              tableName === "drive_files"
                ? {
                    id: randomUUID(),
                    folderId: null,
                    status: "pending",
                    confirmedAt: null,
                    expiresAt: null,
                    createdAt: now,
                    ...v,
                  }
                : tableName === "drive_folders"
                  ? {
                      id: randomUUID(),
                      parentId: null,
                      createdAt: now,
                      ...v,
                    }
                  : {
                      id: randomUUID(),
                      createdAt: now,
                      ...v,
                    };
            return base;
          });
          let committed = false;
          const commit = () => {
            if (!committed) {
              committed = true;
              tables[tableName].push(...inserted);
            }
            return inserted;
          };
          return {
            returning() {
              return Promise.resolve(commit());
            },
            then(resolve: (v: unknown) => unknown) {
              return Promise.resolve(commit()).then(resolve);
            },
          };
        },
      };
    },
    update(table: Parameters<typeof getTableConfig>[0]) {
      const tableName = getTableConfig(table).name as TableName;
      const colMap = TABLE_COLS[tableName];
      return {
        set(patch: Row) {
          let whereExpr: unknown;
          const apply = () => {
            const { sql, params } = whereExpr
              ? dialect.sqlToQuery(whereExpr as never)
              : { sql: "", params: [] };
            const updated: Row[] = [];
            for (const row of tables[tableName]) {
              if (!whereExpr || evalPredicate(sql, params, row, colMap)) {
                Object.assign(row, patch);
                updated.push(row);
              }
            }
            return updated;
          };
          return {
            where(expr: unknown) {
              whereExpr = expr;
              return {
                returning: () => Promise.resolve(apply()),
                then: (resolve: (v: unknown) => unknown) =>
                  Promise.resolve(apply()).then(resolve),
              };
            },
          };
        },
      };
    },
    delete(table: Parameters<typeof getTableConfig>[0]) {
      const tableName = getTableConfig(table).name as TableName;
      const colMap = TABLE_COLS[tableName];
      return {
        where(expr: unknown) {
          const apply = () => {
            const { sql, params } = dialect.sqlToQuery(expr as never);
            const kept: Row[] = [];
            const removed: Row[] = [];
            for (const row of tables[tableName]) {
              if (evalPredicate(sql, params, row, colMap)) removed.push(row);
              else kept.push(row);
            }
            tables[tableName] = kept;
            return removed;
          };
          return {
            returning: () => Promise.resolve(apply()),
            then: (resolve: (v: unknown) => unknown) =>
              Promise.resolve(apply()).then(resolve),
          };
        },
      };
    },
  };
  return exec;
}

vi.mock("@/db", () => ({
  db: makeExecutor(fakeDbState.tables),
}));

import { NotFoundError, OrgScopeError } from "@/lib/org-scope";
import { InMemoryObjectStore, R2ObjectStore } from "./storage";
import {
  DRIVE_MAX_FILE_BYTES,
  DRIVE_QUOTA_BYTES,
  DriveConfigError,
  DriveError,
  confirmUpload,
  createFolder,
  deleteFile,
  driveUsageBytes,
  listFolderWithParent,
  presignDownloadUrl,
  presignUpload,
  purgeExpiredDrivePending,
  sanitizeFileName,
  sanitizeMimeType,
} from "./service";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "99999999-9999-4999-8999-999999999999";
const USER_1 = "22222222-2222-4222-8222-222222222222";
const USER_2 = "33333333-3333-4333-8333-333333333333";
const ADMIN_1 = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  fakeDbState.tables.org_memberships = [
    { id: randomUUID(), orgId: ORG_A, userId: USER_1, role: "member" },
    { id: randomUUID(), orgId: ORG_A, userId: USER_2, role: "member" },
    { id: randomUUID(), orgId: ORG_A, userId: ADMIN_1, role: "admin" },
    { id: randomUUID(), orgId: ORG_B, userId: USER_2, role: "owner" },
  ];
  fakeDbState.tables.audit_logs = [];
  fakeDbState.tables.drive_folders = [];
  fakeDbState.tables.drive_files = [];
});

// Unit murni: bagian service yang bisa diuji tanpa DB/R2.
describe("sanitizeFileName", () => {
  it("mengganti pemisah path dan blokir traversal", () => {
    expect(sanitizeFileName("a/b\\c.txt")).toBe("a-b-c.txt");
    const trav = sanitizeFileName("../../etc/passwd");
    expect(trav).not.toContain("..");
    expect(trav.startsWith(".")).toBe(false);
    expect(() => sanitizeFileName("..")).toThrow();
    expect(() => sanitizeFileName("")).toThrow();
  });

  it("membuang kontrol karakter dan batasi panjang", () => {
    expect(sanitizeFileName("do\u0000c.pdf")).toBe("doc.pdf");
    expect(sanitizeFileName("x".repeat(300)).length).toBe(200);
  });
});

describe("sanitizeMimeType", () => {
  it("menerima MIME valid dan menetralkan tipe konten aktif (XSS)", () => {
    expect(sanitizeMimeType("  application/pdf  ")).toBe("application/pdf");
    expect(sanitizeMimeType("text/html")).toBe("application/octet-stream");
    expect(sanitizeMimeType("IMAGE/SVG+XML")).toBe("application/octet-stream");
    expect(sanitizeMimeType("application/xhtml+xml")).toBe(
      "application/octet-stream",
    );
    expect(sanitizeMimeType("text/xml")).toBe("application/octet-stream");
    expect(sanitizeMimeType("application/xml")).toBe(
      "application/octet-stream",
    );
  });

  it("menolak MIME kosong, tidak valid, atau terlalu panjang", () => {
    expect(() => sanitizeMimeType("")).toThrow(DriveError);
    expect(() => sanitizeMimeType("not-a-mime")).toThrow(DriveError);
    expect(() => sanitizeMimeType("text/html; charset=utf-8")).toThrow(
      DriveError,
    );
    expect(() =>
      sanitizeMimeType(`application/${"a".repeat(120)}`),
    ).toThrow(DriveError);
  });
});

describe("kuota", () => {
  it("10 GiB biner (bukan desimal)", () => {
    expect(DRIVE_QUOTA_BYTES).toBe(10 * 1024 ** 3);
  });
});

describe("drive service with InMemoryObjectStore", () => {
  it("presignUpload creates pending row, deterministic URL, and audit log", async () => {
    const store = new InMemoryObjectStore();
    const res = await presignUpload(
      USER_1,
      ORG_A,
      "kontrak.pdf",
      "application/pdf",
      2048,
      null,
      store,
    );

    expect(res.key).toMatch(new RegExp(`^${ORG_A}/[^/]+/kontrak\\.pdf$`));
    expect(res.contentType).toBe("application/pdf");
    expect(res.uploadUrl).toContain(res.key);
    expect(res.expiresInSeconds).toBe(900);
    expect(fakeDbState.tables.drive_files).toHaveLength(1);
    expect(fakeDbState.tables.drive_files[0].status).toBe("pending");
    expect(fakeDbState.tables.audit_logs).toHaveLength(1);
    expect(fakeDbState.tables.audit_logs[0].action).toBe("drive.file.presign");
  });

  it("dedupes double-submit within 5 minutes and isolates differing MIME/folder", async () => {
    const store = new InMemoryObjectStore();
    const first = await presignUpload(
      USER_1,
      ORG_A,
      "a.png",
      "image/png",
      1024,
      null,
      store,
    );
    const second = await presignUpload(
      USER_1,
      ORG_A,
      "a.png",
      "image/png",
      1024,
      null,
      store,
    );
    expect(second.fileId).toBe(first.fileId);
    expect(second.key).toBe(first.key);
    expect(fakeDbState.tables.drive_files).toHaveLength(1);

    const diffMime = await presignUpload(
      USER_1,
      ORG_A,
      "a.png",
      "image/jpeg",
      1024,
      null,
      store,
    );
    expect(diffMime.fileId).not.toBe(first.fileId);
    expect(fakeDbState.tables.drive_files).toHaveLength(2);
  });

  it("enforces file size limits, folder ownership, and org quota", async () => {
    const store = new InMemoryObjectStore();
    await expect(
      presignUpload(USER_1, ORG_A, "bad.bin", "application/octet-stream", 0, null, store),
    ).rejects.toThrow(DriveError);
    await expect(
      presignUpload(
        USER_1,
        ORG_A,
        "huge.bin",
        "application/octet-stream",
        DRIVE_MAX_FILE_BYTES + 1,
        null,
        store,
      ),
    ).rejects.toThrow(DriveError);

    const foreignFolder = await createFolder(USER_2, ORG_B, "Rahasia");
    await expect(
      presignUpload(
        USER_1,
        ORG_A,
        "doc.pdf",
        "application/pdf",
        100,
        foreignFolder.id,
        store,
      ),
    ).rejects.toThrow(NotFoundError);

    // Fill quota directly with confirmed files
    fakeDbState.tables.drive_files.push({
      id: randomUUID(),
      orgId: ORG_A,
      folderId: null,
      key: `${ORG_A}/full/a.bin`,
      fileName: "a.bin",
      mimeType: "application/octet-stream",
      sizeBytes: DRIVE_QUOTA_BYTES - 100,
      uploadedBy: USER_1,
      status: "confirmed",
      confirmedAt: new Date(),
      expiresAt: null,
      createdAt: new Date(),
    });
    expect(await driveUsageBytes(ORG_A)).toBe(DRIVE_QUOTA_BYTES - 100);

    await expect(
      presignUpload(
        USER_1,
        ORG_A,
        "over.bin",
        "application/octet-stream",
        101,
        null,
        store,
      ),
    ).rejects.toThrow(/Kuota drive organisasi penuh/);
    expect(fakeDbState.tables.drive_files).toHaveLength(1);
  });

  it("purgeExpiredDrivePending and presign purge clear expired pending objects and free quota", async () => {
    const store = new InMemoryObjectStore();
    const expiredKey = `${ORG_A}/expired/old.bin`;
    const activeKey = `${ORG_A}/active/keep.bin`;
    store.put(expiredKey, DRIVE_QUOTA_BYTES - 500);
    store.put(activeKey, 200);

    fakeDbState.tables.drive_files.push(
      {
        id: randomUUID(),
        orgId: ORG_A,
        folderId: null,
        key: expiredKey,
        fileName: "old.bin",
        mimeType: "application/octet-stream",
        sizeBytes: DRIVE_QUOTA_BYTES - 500,
        uploadedBy: USER_1,
        status: "pending",
        confirmedAt: null,
        expiresAt: new Date(Date.now() - 60_000),
        createdAt: new Date(Date.now() - 600_000),
      },
      {
        id: randomUUID(),
        orgId: ORG_A,
        folderId: null,
        key: activeKey,
        fileName: "keep.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 200,
        uploadedBy: USER_1,
        status: "pending",
        confirmedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      },
    );

    const res = await presignUpload(
      USER_1,
      ORG_A,
      "fresh.bin",
      "application/octet-stream",
      1000,
      null,
      store,
    );
    expect(res.fileId).toBeTruthy();
    expect(store.has(expiredKey)).toBe(false);
    expect(store.has(activeKey)).toBe(true);

    // Direct purgeExpiredDrivePending removes newly expired pending rows too
    fakeDbState.tables.drive_files[0].expiresAt = new Date(Date.now() - 1000);
    await purgeExpiredDrivePending(ORG_A, store);
    expect(store.has(activeKey)).toBe(false);
    expect(fakeDbState.tables.drive_files).toHaveLength(1);
  });

  it("confirmUpload succeeds idempotently, rejects missing objects & size mismatches, and handles TOCTOU recheck", async () => {
    const store = new InMemoryObjectStore();

    // 1. Happy path + idempotent second call
    const okPresign = await presignUpload(
      USER_1,
      ORG_A,
      "ok.pdf",
      "application/pdf",
      512,
      null,
      store,
    );
    store.put(okPresign.key, 512, "application/pdf");
    const confirmed = await confirmUpload(
      USER_1,
      ORG_A,
      okPresign.fileId,
      store,
    );
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.expiresAt).toBeNull();
    const again = await confirmUpload(USER_1, ORG_A, okPresign.fileId, store);
    expect(again.id).toBe(confirmed.id);

    // 2. Missing object -> removes pending DB row + throws DriveError
    const missingPresign = await presignUpload(
      USER_1,
      ORG_A,
      "missing.pdf",
      "application/pdf",
      512,
      null,
      store,
    );
    await expect(
      confirmUpload(USER_1, ORG_A, missingPresign.fileId, store),
    ).rejects.toThrow(/Ukuran objek tidak sesuai/);
    expect(
      fakeDbState.tables.drive_files.find((f) => f.id === missingPresign.fileId),
    ).toBeUndefined();

    // 3. Size mismatch -> removes object from store + removes DB row
    const badSize = await presignUpload(
      USER_1,
      ORG_A,
      "mismatch.pdf",
      "application/pdf",
      512,
      null,
      store,
    );
    store.put(badSize.key, 999);
    await expect(
      confirmUpload(USER_1, ORG_A, badSize.fileId, store),
    ).rejects.toThrow(/Ukuran objek tidak sesuai/);
    expect(store.has(badSize.key)).toBe(false);
    expect(
      fakeDbState.tables.drive_files.find((f) => f.id === badSize.fileId),
    ).toBeUndefined();

    // 4. TOCTOU mismatch on 2nd HEAD -> rolls back confirmation & deletes object
    const toctou = await presignUpload(
      USER_1,
      ORG_A,
      "toctou.pdf",
      "application/pdf",
      512,
      null,
      store,
    );
    store.put(toctou.key, 512);
    const spy = vi
      .spyOn(store, "headObject")
      .mockResolvedValueOnce({ contentLength: 512 })
      .mockResolvedValueOnce({ contentLength: 1024 });
    await expect(
      confirmUpload(USER_1, ORG_A, toctou.fileId, store),
    ).rejects.toThrow(/Ukuran objek tidak sesuai/);
    expect(store.has(toctou.key)).toBe(false);
    expect(
      fakeDbState.tables.drive_files.find((f) => f.id === toctou.fileId),
    ).toBeUndefined();
    spy.mockRestore();

    // 5. Transient HEAD error on recheck retries and recovers
    const retryFile = await presignUpload(
      USER_1,
      ORG_A,
      "retry.pdf",
      "application/pdf",
      512,
      null,
      store,
    );
    store.put(retryFile.key, 512);
    const retrySpy = vi
      .spyOn(store, "headObject")
      .mockResolvedValueOnce({ contentLength: 512 })
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce({ contentLength: 512 });
    const recovered = await confirmUpload(
      USER_1,
      ORG_A,
      retryFile.fileId,
      store,
    );
    expect(recovered.status).toBe("confirmed");
    retrySpy.mockRestore();
  });

  it("deleteFile enforces owner/admin permissions, config guard, and audits object-delete failure", async () => {
    const store = new InMemoryObjectStore();
    const p1 = await presignUpload(
      USER_1,
      ORG_A,
      "mine.txt",
      "text/plain",
      64,
      null,
      store,
    );
    store.put(p1.key, 64);
    await confirmUpload(USER_1, ORG_A, p1.fileId, store);

    // Cross-org delete -> NotFoundError
    await expect(deleteFile(USER_2, ORG_B, p1.fileId, store)).rejects.toThrow(
      NotFoundError,
    );
    // Non-owner member -> OrgScopeError
    await expect(deleteFile(USER_2, ORG_A, p1.fileId, store)).rejects.toThrow(
      OrgScopeError,
    );
    // Unconfigured R2ObjectStore -> DriveConfigError BEFORE deleting DB row
    const unconfigured = new R2ObjectStore(() => {
      throw new DriveConfigError("Konfigurasi drive (R2) belum lengkap.");
    });
    await expect(
      deleteFile(USER_1, ORG_A, p1.fileId, unconfigured),
    ).rejects.toThrow(DriveConfigError);
    expect(
      fakeDbState.tables.drive_files.find((f) => f.id === p1.fileId),
    ).toBeDefined();

    // Owner deletes -> DB row + store object gone + audit recorded
    await deleteFile(USER_1, ORG_A, p1.fileId, store);
    expect(store.has(p1.key)).toBe(false);
    expect(
      fakeDbState.tables.drive_files.find((f) => f.id === p1.fileId),
    ).toBeUndefined();
    expect(fakeDbState.tables.audit_logs.at(-1)?.action).toBe(
      "drive.file.delete",
    );

    // Admin can delete another member's file; deleteObject error is audited
    const p2 = await presignUpload(
      USER_1,
      ORG_A,
      "admin-del.txt",
      "text/plain",
      64,
      null,
      store,
    );
    store.put(p2.key, 64);
    await confirmUpload(USER_1, ORG_A, p2.fileId, store);
    vi.spyOn(store, "deleteObject").mockRejectedValueOnce(new Error("R2 down"));
    await expect(deleteFile(ADMIN_1, ORG_A, p2.fileId, store)).rejects.toThrow(
      "R2 down",
    );
    expect(fakeDbState.tables.audit_logs.at(-1)?.action).toBe(
      "drive.file.delete.object_failed",
    );
  });

  it("presignDownloadUrl scopes keys to org and neutralizes active MIME", async () => {
    const store = new InMemoryObjectStore();
    await expect(
      presignDownloadUrl(
        USER_1,
        ORG_A,
        `${ORG_B}/secret/a.pdf`,
        "application/pdf",
        300,
        store,
      ),
    ).rejects.toThrow(NotFoundError);

    const url = await presignDownloadUrl(
      USER_1,
      ORG_A,
      `${ORG_A}/1/page.html`,
      "text/html",
      300,
      store,
    );
    const parsed = new URL(url);
    expect(parsed.searchParams.get("responseContentType")).toBe(
      "application/octet-stream",
    );
    expect(parsed.searchParams.get("expires")).toBe("300");
  });

  it("listFolderWithParent returns parentFolderId, folders, and confirmed files only", async () => {
    const store = new InMemoryObjectStore();
    const rootFolder = await createFolder(USER_1, ORG_A, "Dokumen");
    const subFolder = await createFolder(
      USER_1,
      ORG_A,
      "Kontrak",
      rootFolder.id,
    );

    const confirmed = await presignUpload(
      USER_1,
      ORG_A,
      "b.pdf",
      "application/pdf",
      128,
      subFolder.id,
      store,
    );
    store.put(confirmed.key, 128);
    await confirmUpload(USER_1, ORG_A, confirmed.fileId, store);

    // Pending file must not show in folder listing
    await presignUpload(
      USER_1,
      ORG_A,
      "pending.pdf",
      "application/pdf",
      128,
      subFolder.id,
      store,
    );

    const rootList = await listFolderWithParent(USER_1, ORG_A, null);
    expect(rootList.parentFolderId).toBeNull();
    expect(rootList.folders.map((f) => f.id)).toEqual([rootFolder.id]);

    const subList = await listFolderWithParent(USER_1, ORG_A, subFolder.id);
    expect(subList.parentFolderId).toBe(rootFolder.id);
    expect(subList.files.map((f) => f.fileName)).toEqual(["b.pdf"]);

    await expect(
      listFolderWithParent(USER_2, ORG_B, subFolder.id),
    ).rejects.toThrow(NotFoundError);
  });
});
