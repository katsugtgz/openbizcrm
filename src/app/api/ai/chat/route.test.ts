import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import { FakeAiCompleter, OpenAiCompatibleCompleter, type AiCompleter } from "@/lib/ai/provider";
import type { MonthSummary } from "@/lib/ai/tools";

type TableName =
  | "org_memberships"
  | "audit_logs"
  | "ai_conversations"
  | "ai_messages";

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
  ai_conversations: buildColumnMap(schema.aiConversations),
  ai_messages: buildColumnMap(schema.aiMessages),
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

  const eqMatch = /^"[^"]+"\."([^"]+)"\s*=\s*\$(\d+)$/i.exec(expr);
  if (eqMatch) {
    return (
      toComparable(resolveCol(eqMatch[1])) ===
      toComparable(paramAt(eqMatch[2]))
    );
  }

  throw new Error(`Unsupported predicate in AI route fake DB: ${expr}`);
}

const ORG_1 = "11111111-1111-4111-8111-111111111111";
const USER_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NON_MEMBER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const DEFAULT_SUMMARY: MonthSummary = {
  deals: 4,
  contacts: 9,
  invoicesPaid: 3,
  invoicesUnpaid: 1,
  posSalesTotal: 2_500_000,
  period: "2026-12-01",
};

const state = vi.hoisted(() => ({
  sessionUser: {
    id: "workos-user-1",
    email: "u1@test.id",
    sessionId: "sess-1",
  } as { id: string; email: string; sessionId: string } | null,
  resolvedIds: {
    userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    orgId: "11111111-1111-4111-8111-111111111111",
  } as { userId: string; orgId: string } | null,
  completer: null as unknown as AiCompleter,
  nowMs: Date.UTC(2026, 11, 4, 4, 0, 0),
  insertSeq: 0,
  summary: {
    deals: 4,
    contacts: 9,
    invoicesPaid: 3,
    invoicesUnpaid: 1,
    posSalesTotal: 2_500_000,
    period: "2026-12-01",
  } as MonthSummary,
  selectCounts: {
    org_memberships: 0,
    audit_logs: 0,
    ai_conversations: 0,
    ai_messages: 0,
  } as Record<TableName, number>,
  tables: {
    org_memberships: [] as Row[],
    audit_logs: [] as Row[],
    ai_conversations: [] as Row[],
    ai_messages: [] as Row[],
  },
}));

function makeExecutor(tables: typeof state.tables) {
  const exec = {
    async transaction<T>(fn: (tx: never) => Promise<T>): Promise<T> {
      const snapshot = structuredClone(tables);
      try {
        return await fn(exec as never);
      } catch (err) {
        tables.org_memberships = snapshot.org_memberships;
        tables.audit_logs = snapshot.audit_logs;
        tables.ai_conversations = snapshot.ai_conversations;
        tables.ai_messages = snapshot.ai_messages;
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
            state.selectCounts[tableName] += 1;
            let rows = [...tables[tableName]];
            if (whereExpr) {
              const { sql, params } = dialect.sqlToQuery(whereExpr as never);
              rows = rows.filter((r) => evalPredicate(sql, params, r, colMap));
            }
            if (orderExpr) {
              const { sql } = dialect.sqlToQuery(orderExpr as never);
              const m = /"([^"]+)"\s+(asc|desc)/i.exec(sql);
              if (m) {
                const prop = colMap.get(m[1]) ?? m[1];
                const dir = m[2].toLowerCase() === "desc" ? -1 : 1;
                rows.sort((a, b) => {
                  const av = a[prop];
                  const bv = b[prop];
                  if (av instanceof Date && bv instanceof Date) {
                    const diff = av.getTime() - bv.getTime();
                    if (diff !== 0) return diff * dir;
                    return (
                      (Number(a.__seq ?? 0) - Number(b.__seq ?? 0)) * dir
                    );
                  }
                  return (
                    String(av ?? "").localeCompare(String(bv ?? "")) * dir
                  );
                });
              }
            }
            if (limitCount !== undefined) rows = rows.slice(0, limitCount);
            if (!fields) {
              return rows.map((r) => {
                const copy = { ...r };
                delete copy.__seq;
                return copy;
              });
            }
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
            const now = new Date(state.nowMs);
            state.insertSeq += 1;
            return {
              id: randomUUID(),
              createdAt: now,
              __seq: state.insertSeq,
              ...v,
            };
          });
          let committed = false;
          const commit = () => {
            if (!committed) {
              committed = true;
              tables[tableName].push(...inserted);
            }
            return inserted.map((r) => {
              const copy: Row = { ...r };
              delete copy.__seq;
              return copy;
            });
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
  };
  return exec;
}

vi.mock("@/db", () => ({
  db: makeExecutor(state.tables),
}));
vi.mock("@/lib/auth", () => ({
  session: { getSession: async () => state.sessionUser },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: async () => state.resolvedIds,
}));
vi.mock("@/lib/ai/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/service")>();
  return {
    ...actual,
    runChatTurn: (
      input: Parameters<typeof actual.runChatTurn>[0],
      deps?: Parameters<typeof actual.runChatTurn>[1],
    ) =>
      actual.runChatTurn(input, {
        completer: state.completer,
        now: () => state.nowMs,
        loadMonthSummary: async () => state.summary,
        ...deps,
      }),
  };
});

import { __resetRateLimits } from "@/app/api/_lib/guards";
import {
  AI_MAX_MESSAGE_LENGTH,
  __resetInFlightTurns,
} from "@/lib/ai/service";
import { POST } from "./route";

function makeRequest(
  body: unknown,
  headers: Record<string, string> = {},
): Request {
  const rawBody = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("https://app.example/api/ai/chat", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: rawBody,
  });
}

function resetSelectCounts() {
  state.selectCounts.org_memberships = 0;
  state.selectCounts.audit_logs = 0;
  state.selectCounts.ai_conversations = 0;
  state.selectCounts.ai_messages = 0;
}

describe("POST /api/ai/chat", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    __resetRateLimits();
    __resetInFlightTurns();
    state.sessionUser = {
      id: "workos-user-1",
      email: "u1@test.id",
      sessionId: "sess-1",
    };
    state.resolvedIds = { userId: USER_1, orgId: ORG_1 };
    state.completer = new FakeAiCompleter({ reply: "Siap, ini ringkasannya." });
    state.nowMs = Date.UTC(2026, 11, 4, 4, 0, 0);
    state.insertSeq = 0;
    state.summary = DEFAULT_SUMMARY;
    resetSelectCounts();
    state.tables.org_memberships = [
      { id: randomUUID(), orgId: ORG_1, userId: USER_1, role: "member" },
      { id: randomUUID(), orgId: ORG_1, userId: USER_2, role: "member" },
    ];
    state.tables.audit_logs = [];
    state.tables.ai_conversations = [];
    state.tables.ai_messages = [];
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it("CSRF lintas-asal (Origin / Referer) => 403", async () => {
    const resOrigin = await POST(
      makeRequest({ message: "Halo" }, { origin: "https://evil.example" }),
    );
    expect(resOrigin.status).toBe(403);
    await expect(resOrigin.json()).resolves.toEqual({ error: "Akses ditolak." });

    const resReferer = await POST(
      makeRequest(
        { message: "Halo" },
        { referer: "https://evil.example/hijack" },
      ),
    );
    expect(resReferer.status).toBe(403);
  });

  it("sesi kosong => 401, ids null / non-member => 403", async () => {
    state.sessionUser = null;
    const unauth = await POST(makeRequest({ message: "Halo" }));
    expect(unauth.status).toBe(401);

    state.sessionUser = {
      id: "workos-user-1",
      email: "u1@test.id",
      sessionId: "sess-1",
    };
    state.resolvedIds = null;
    const noIds = await POST(makeRequest({ message: "Halo" }));
    expect(noIds.status).toBe(403);

    state.resolvedIds = { userId: NON_MEMBER, orgId: ORG_1 };
    const nonMember = await POST(makeRequest({ message: "Halo" }));
    expect(nonMember.status).toBe(403);
  });

  it("rate limit > 20 permintaan/menit => 429 dengan Retry-After", async () => {
    for (let i = 0; i < 20; i++) {
      const res = await POST(makeRequest({ message: `Pesan ${i}` }));
      expect(res.status).toBe(200);
    }
    const limited = await POST(makeRequest({ message: "Pesan ke-21" }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    await expect(limited.json()).resolves.toEqual({
      error: "Terlalu banyak permintaan. Coba lagi.",
    });
  });

  it("validasi request: JSON invalid (400), pesan kosong (400), pesan kepanjangan (413), UUID invalid (400)", async () => {
    const badJson = await POST(makeRequest("{not-json"));
    expect(badJson.status).toBe(400);

    const nullJson = await POST(makeRequest("null"));
    expect(nullJson.status).toBe(400);

    const emptyMsg = await POST(makeRequest({ message: "   " }));
    expect(emptyMsg.status).toBe(400);

    const longMsg = await POST(
      makeRequest({ message: "x".repeat(AI_MAX_MESSAGE_LENGTH + 1) }),
    );
    expect(longMsg.status).toBe(413);

    const badConv = await POST(
      makeRequest({ message: "Halo", conversationId: "bukan-uuid" }),
    );
    expect(badConv.status).toBe(400);
  });

  it("AI belum dikonfigurasi dan HTTP non-loopback di produksi => 503 generik tanpa menulis DB", async () => {
    state.completer = new OpenAiCompatibleCompleter(() => undefined);
    const unconfigured = await POST(makeRequest({ message: "Halo" }));
    expect(unconfigured.status).toBe(503);
    await expect(unconfigured.json()).resolves.toEqual({
      error: "Layanan AI belum dikonfigurasi.",
    });
    expect(state.tables.ai_conversations).toHaveLength(0);

    state.completer = new OpenAiCompatibleCompleter((k) =>
      k === "AI_GATEWAY_URL"
        ? "http://gw.example/v1"
        : k === "NODE_ENV"
          ? "production"
          : undefined,
    );
    const insecureProd = await POST(makeRequest({ message: "Halo" }));
    expect(insecureProd.status).toBe(503);
    await expect(insecureProd.json()).resolves.toEqual({
      error: "Layanan AI tidak tersedia.",
    });
    expect(state.tables.ai_conversations).toHaveLength(0);
  });

  it("ownership conversation milik user lain => 404 tanpa memanggil AI", async () => {
    const convId = randomUUID();
    state.tables.ai_conversations.push({
      id: convId,
      orgId: ORG_1,
      userId: USER_2,
      createdAt: new Date(state.nowMs),
    });
    const fake = new FakeAiCompleter({ reply: "Tidak terpanggil" });
    state.completer = fake;

    const res = await POST(
      makeRequest({ message: "Intip", conversationId: convId }),
    );
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({
      error: "Percakapan tidak ditemukan.",
    });
    expect(fake.calls).toHaveLength(0);
  });

  it("happy path: menyimpan conversation + pesan, lanjut turn dengan 1 SELECT ai_conversations", async () => {
    const fake = new FakeAiCompleter({
      reply: (req) => `Balasan untuk: ${req.messages.at(-1)?.content}`,
    });
    state.completer = fake;

    const res1 = await POST(
      makeRequest(
        { message: "Berapa deal bulan ini?" },
        { origin: "https://app.example" },
      ),
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      conversationId: string;
      reply: string;
      summary: string;
    };
    expect(body1.reply).toBe("Balasan untuk: Berapa deal bulan ini?");
    expect(body1.summary).toContain("Deal baru: 4");
    expect(state.tables.ai_conversations).toHaveLength(1);
    expect(state.tables.ai_messages).toHaveLength(2);

    resetSelectCounts();
    state.nowMs += 20_000;
    const res2 = await POST(
      makeRequest({
        message: "Kalau faktur?",
        conversationId: body1.conversationId,
      }),
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as {
      conversationId: string;
      reply: string;
      summary: string;
    };
    expect(body2.conversationId).toBe(body1.conversationId);
    expect(body2.reply).toBe("Balasan untuk: Kalau faktur?");
    expect(state.tables.ai_messages).toHaveLength(4);
    expect(state.selectCounts.ai_conversations).toBe(1);
  });

  it("resubmit dedupe dalam 10 detik: retry setelah 502 tidak menduplikasi pesan user", async () => {
    const convId = randomUUID();
    state.tables.ai_conversations.push({
      id: convId,
      orgId: ORG_1,
      userId: USER_1,
      createdAt: new Date(state.nowMs),
    });

    state.completer = new FakeAiCompleter({
      reply: () => {
        throw new Error("upstream 500 internal secret");
      },
    });
    const failed = await POST(
      makeRequest({ message: "Coba lagi", conversationId: convId }),
    );
    expect(failed.status).toBe(502);
    await expect(failed.json()).resolves.toEqual({
      error: "Gagal memanggil AI. Coba lagi.",
      conversationId: convId,
    });
    expect(
      state.tables.ai_messages.filter((m) => m.role === "user"),
    ).toHaveLength(1);

    state.nowMs += 4_000;
    state.completer = new FakeAiCompleter({ reply: "Berhasil di retry" });
    const retried = await POST(
      makeRequest({ message: "Coba lagi", conversationId: convId }),
    );
    expect(retried.status).toBe(200);
    await expect(retried.json()).resolves.toMatchObject({
      conversationId: convId,
      reply: "Berhasil di retry",
    });
    expect(
      state.tables.ai_messages.filter((m) => m.role === "user"),
    ).toHaveLength(1);
    expect(
      state.tables.ai_messages.filter((m) => m.role === "assistant"),
    ).toHaveLength(1);
  });

  it("turn konkuren pada conversation yang sama => 409", async () => {
    const convId = randomUUID();
    state.tables.ai_conversations.push({
      id: convId,
      orgId: ORG_1,
      userId: USER_1,
      createdAt: new Date(state.nowMs),
    });

    let release!: (text: string) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    state.completer = new FakeAiCompleter({
      reply: () =>
        new Promise<string>((resolve) => {
          markStarted();
          release = resolve;
        }),
    });

    const first = POST(
      makeRequest({ message: "Pesan satu", conversationId: convId }),
    );
    await started;

    const conflict = await POST(
      makeRequest({ message: "Pesan dua", conversationId: convId }),
    );
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toEqual({
      error: "Percakapan sedang diproses. Coba lagi.",
      conversationId: convId,
    });

    release("Selesai");
    const firstRes = await first;
    expect(firstRes.status).toBe(200);
  });

  it("timeout / error gateway => 502 tanpa membocorkan detail error mentah", async () => {
    const convId = randomUUID();
    state.tables.ai_conversations.push({
      id: convId,
      orgId: ORG_1,
      userId: USER_1,
      createdAt: new Date(state.nowMs),
    });

    state.completer = new FakeAiCompleter({
      reply: () => {
        throw new DOMException(
          "The operation was aborted due to timeout at http://secret.internal",
          "TimeoutError",
        );
      },
    });

    const res = await POST(
      makeRequest({ message: "Halo?", conversationId: convId }),
    );
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string; conversationId: string };
    expect(body).toEqual({
      error: "Gagal memanggil AI. Coba lagi.",
      conversationId: convId,
    });
    expect(JSON.stringify(body)).not.toContain("secret.internal");
  });
});
