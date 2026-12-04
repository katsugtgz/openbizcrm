import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";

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

  throw new Error(`Unsupported predicate in AI fake DB: ${expr}`);
}

const fakeDbState = vi.hoisted(() => ({
  nowMs: Date.UTC(2026, 11, 4, 3, 0, 0),
  insertSeq: 0,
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

function makeExecutor(tables: typeof fakeDbState.tables) {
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
            fakeDbState.selectCounts[tableName] += 1;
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
            const now = new Date(fakeDbState.nowMs);
            fakeDbState.insertSeq += 1;
            return {
              id: randomUUID(),
              createdAt: now,
              __seq: fakeDbState.insertSeq,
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
  db: makeExecutor(fakeDbState.tables),
}));

import { NotFoundError, OrgScopeError } from "@/lib/org-scope";
import type { MonthSummary } from "./tools";
import {
  AI_GENERATION_TIMEOUT_MS,
  AI_MAX_MESSAGE_LENGTH,
  AI_RESUBMIT_DEDUPE_WINDOW_MS,
  AiConfigError,
  AiGatewayError,
  AiTurnConflictError,
  AiValidationError,
  FakeAiCompleter,
  OpenAiCompatibleCompleter,
  __resetInFlightTurns,
  runChatTurn,
} from "./service";

const ORG_1 = "11111111-1111-4111-8111-111111111111";
const ORG_2 = "22222222-2222-4222-8222-222222222222";
const USER_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_USER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const SAMPLE_SUMMARY: MonthSummary = {
  deals: 3,
  contacts: 5,
  invoicesPaid: 2,
  invoicesUnpaid: 1,
  posSalesTotal: 1_500_000,
  period: "2026-12-01",
};

function resetSelectCounts() {
  fakeDbState.selectCounts.org_memberships = 0;
  fakeDbState.selectCounts.audit_logs = 0;
  fakeDbState.selectCounts.ai_conversations = 0;
  fakeDbState.selectCounts.ai_messages = 0;
}

function seedDefaults() {
  fakeDbState.nowMs = Date.UTC(2026, 11, 4, 3, 0, 0);
  fakeDbState.insertSeq = 0;
  resetSelectCounts();
  fakeDbState.tables.org_memberships = [
    { id: randomUUID(), orgId: ORG_1, userId: USER_1, role: "member" },
    { id: randomUUID(), orgId: ORG_1, userId: USER_2, role: "member" },
    { id: randomUUID(), orgId: ORG_2, userId: OTHER_USER, role: "owner" },
  ];
  fakeDbState.tables.audit_logs = [];
  fakeDbState.tables.ai_conversations = [];
  fakeDbState.tables.ai_messages = [];
}

describe("ai service (runChatTurn)", () => {
  beforeEach(() => {
    seedDefaults();
    __resetInFlightTurns();
  });

  it("membuat conversation baru + audit, menyimpan pesan user & assistant, dan melakukan 0 SELECT ai_conversations", async () => {
    const completer = new FakeAiCompleter({ reply: "Omzet bulan ini Rp 1.500.000." });

    const result = await runChatTurn(
      { userId: USER_1, orgId: ORG_1, message: "  Ringkasan bulan ini?  " },
      {
        completer,
        now: () => fakeDbState.nowMs,
        loadMonthSummary: async () => SAMPLE_SUMMARY,
      },
    );

    expect(result.reply).toBe("Omzet bulan ini Rp 1.500.000.");
    expect(result.deduped).toBe(false);
    expect(result.summary).toContain("Deal baru: 3");
    expect(result.summary).toContain("Total penjualan POS: Rp 1.500.000");

    expect(fakeDbState.tables.ai_conversations).toHaveLength(1);
    expect(fakeDbState.tables.ai_conversations[0]).toMatchObject({
      id: result.conversationId,
      orgId: ORG_1,
      userId: USER_1,
    });
    expect(fakeDbState.tables.audit_logs).toHaveLength(1);
    expect(fakeDbState.tables.audit_logs[0]).toMatchObject({
      orgId: ORG_1,
      userId: USER_1,
      action: "ai.conversation.create",
      entity: "ai_conversation",
      entityId: result.conversationId,
    });
    expect(
      fakeDbState.tables.ai_messages.map((m) => [m.role, m.content]),
    ).toEqual([
      ["user", "Ringkasan bulan ini?"],
      ["assistant", "Omzet bulan ini Rp 1.500.000."],
    ]);

    expect(completer.calls).toHaveLength(1);
    expect(completer.calls[0].timeoutMs).toBe(AI_GENERATION_TIMEOUT_MS);
    expect(completer.calls[0].system).toContain("Deal baru: 3");
    expect(completer.calls[0].messages).toEqual([
      { role: "user", content: "Ringkasan bulan ini?" },
    ]);

    expect(fakeDbState.selectCounts.ai_conversations).toBe(0);
    expect(fakeDbState.selectCounts.ai_messages).toBe(0);
  });

  it("melanjutkan conversation milik user dengan hanya 1 SELECT ai_conversations dan 1 SELECT ai_messages", async () => {
    const convId = randomUUID();
    fakeDbState.tables.ai_conversations.push({
      id: convId,
      orgId: ORG_1,
      userId: USER_1,
      createdAt: new Date(fakeDbState.nowMs - 30_000),
    });
    fakeDbState.tables.ai_messages.push(
      {
        id: randomUUID(),
        conversationId: convId,
        orgId: ORG_1,
        role: "user",
        content: "Pertanyaan 1",
        createdAt: new Date(fakeDbState.nowMs - 20_000),
      },
      {
        id: randomUUID(),
        conversationId: convId,
        orgId: ORG_1,
        role: "assistant",
        content: "Jawaban 1",
        createdAt: new Date(fakeDbState.nowMs - 15_000),
      },
    );
    resetSelectCounts();

    const completer = new FakeAiCompleter({ reply: "Jawaban 2" });
    const result = await runChatTurn(
      {
        userId: USER_1,
        orgId: ORG_1,
        conversationId: convId,
        message: "Pertanyaan 2",
      },
      {
        completer,
        now: () => fakeDbState.nowMs,
        loadMonthSummary: async () => SAMPLE_SUMMARY,
      },
    );

    expect(result).toMatchObject({
      conversationId: convId,
      reply: "Jawaban 2",
      deduped: false,
    });
    expect(completer.calls[0].messages).toEqual([
      { role: "user", content: "Pertanyaan 1" },
      { role: "assistant", content: "Jawaban 1" },
      { role: "user", content: "Pertanyaan 2" },
    ]);
    expect(fakeDbState.selectCounts.ai_conversations).toBe(1);
    expect(fakeDbState.selectCounts.ai_messages).toBe(1);
  });

  it("menolak conversation milik user lain (same org / cross org / tidak ada) dengan NotFoundError", async () => {
    const convId = randomUUID();
    fakeDbState.tables.ai_conversations.push({
      id: convId,
      orgId: ORG_1,
      userId: USER_1,
      createdAt: new Date(fakeDbState.nowMs),
    });
    const completer = new FakeAiCompleter({ reply: "Tidak boleh dipanggil" });

    // User lain di org yang sama
    await expect(
      runChatTurn(
        {
          userId: USER_2,
          orgId: ORG_1,
          conversationId: convId,
          message: "Bajak",
        },
        { completer, loadMonthSummary: async () => SAMPLE_SUMMARY },
      ),
    ).rejects.toThrow(NotFoundError);

    // User di org lain
    await expect(
      runChatTurn(
        {
          userId: OTHER_USER,
          orgId: ORG_2,
          conversationId: convId,
          message: "Lintas org",
        },
        { completer, loadMonthSummary: async () => SAMPLE_SUMMARY },
      ),
    ).rejects.toThrow(NotFoundError);

    // Conversation tidak ada
    await expect(
      runChatTurn(
        {
          userId: USER_1,
          orgId: ORG_1,
          conversationId: randomUUID(),
          message: "Hilang",
        },
        { completer, loadMonthSummary: async () => SAMPLE_SUMMARY },
      ),
    ).rejects.toThrow(NotFoundError);

    expect(completer.calls).toHaveLength(0);
    expect(fakeDbState.tables.ai_messages).toHaveLength(0);
  });

  it("menduplikasi-tolak resubmit pesan identik dalam jendela 10 detik dan menyisipkan baru setelah jendela habis", async () => {
    const convId = randomUUID();
    fakeDbState.tables.ai_conversations.push({
      id: convId,
      orgId: ORG_1,
      userId: USER_1,
      createdAt: new Date(fakeDbState.nowMs),
    });

    const failingCompleter = new FakeAiCompleter({
      reply: () => {
        throw new Error("gateway timeout");
      },
    });
    await expect(
      runChatTurn(
        {
          userId: USER_1,
          orgId: ORG_1,
          conversationId: convId,
          message: "Halo?",
        },
        {
          completer: failingCompleter,
          now: () => fakeDbState.nowMs,
          loadMonthSummary: async () => SAMPLE_SUMMARY,
        },
      ),
    ).rejects.toThrow(AiGatewayError);

    expect(
      fakeDbState.tables.ai_messages.filter((m) => m.role === "user"),
    ).toHaveLength(1);
    expect(
      fakeDbState.tables.ai_messages.filter((m) => m.role === "assistant"),
    ).toHaveLength(0);

    // Retry identik dalam 5 detik (< AI_RESUBMIT_DEDUPE_WINDOW_MS) -> deduped: true
    fakeDbState.nowMs += 5_000;
    const okCompleter = new FakeAiCompleter({ reply: "Halo balik!" });
    const retried = await runChatTurn(
      {
        userId: USER_1,
        orgId: ORG_1,
        conversationId: convId,
        message: "Halo?",
      },
      {
        completer: okCompleter,
        now: () => fakeDbState.nowMs,
        loadMonthSummary: async () => SAMPLE_SUMMARY,
      },
    );

    expect(retried.deduped).toBe(true);
    expect(retried.reply).toBe("Halo balik!");
    expect(
      fakeDbState.tables.ai_messages.filter((m) => m.role === "user"),
    ).toHaveLength(1);
    expect(
      fakeDbState.tables.ai_messages.filter((m) => m.role === "assistant"),
    ).toHaveLength(1);

    // Pesan gagal baru + retry setelah jendela >= 10 detik -> deduped: false
    fakeDbState.nowMs += 1_000;
    await expect(
      runChatTurn(
        {
          userId: USER_1,
          orgId: ORG_1,
          conversationId: convId,
          message: "Pertanyaan baru",
        },
        {
          completer: failingCompleter,
          now: () => fakeDbState.nowMs,
          loadMonthSummary: async () => SAMPLE_SUMMARY,
        },
      ),
    ).rejects.toThrow(AiGatewayError);

    fakeDbState.nowMs += AI_RESUBMIT_DEDUPE_WINDOW_MS;
    const afterWindow = await runChatTurn(
      {
        userId: USER_1,
        orgId: ORG_1,
        conversationId: convId,
        message: "Pertanyaan baru",
      },
      {
        completer: okCompleter,
        now: () => fakeDbState.nowMs,
        loadMonthSummary: async () => SAMPLE_SUMMARY,
      },
    );
    expect(afterWindow.deduped).toBe(false);
    expect(
      fakeDbState.tables.ai_messages.filter(
        (m) => m.role === "user" && m.content === "Pertanyaan baru",
      ),
    ).toHaveLength(2);
  });

  it("mengunci turn konkuren per conversationId (AiTurnConflictError) dan melepas lock di finally", async () => {
    const conv1 = randomUUID();
    const conv2 = randomUUID();
    fakeDbState.tables.ai_conversations.push(
      {
        id: conv1,
        orgId: ORG_1,
        userId: USER_1,
        createdAt: new Date(fakeDbState.nowMs),
      },
      {
        id: conv2,
        orgId: ORG_1,
        userId: USER_1,
        createdAt: new Date(fakeDbState.nowMs),
      },
    );

    let releaseTurn!: (reply: string) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const slowCompleter = new FakeAiCompleter({
      reply: () =>
        new Promise<string>((resolve) => {
          markStarted();
          releaseTurn = resolve;
        }),
    });

    const firstPromise = runChatTurn(
      {
        userId: USER_1,
        orgId: ORG_1,
        conversationId: conv1,
        message: "Turn pertama",
      },
      {
        completer: slowCompleter,
        now: () => fakeDbState.nowMs,
        loadMonthSummary: async () => SAMPLE_SUMMARY,
      },
    );

    await started;

    // Conversation yang sama ditolak dengan AiTurnConflictError
    try {
      await runChatTurn(
        {
          userId: USER_1,
          orgId: ORG_1,
          conversationId: conv1,
          message: "Tabrakan",
        },
        {
          completer: new FakeAiCompleter({ reply: "ok" }),
          now: () => fakeDbState.nowMs,
          loadMonthSummary: async () => SAMPLE_SUMMARY,
        },
      );
      expect.unreachable("should reject concurrent turn");
    } catch (err) {
      expect(err).toBeInstanceOf(AiTurnConflictError);
      expect((err as AiTurnConflictError).conversationId).toBe(conv1);
    }

    // Conversation berbeda tetap berjalan paralel
    const otherRes = await runChatTurn(
      {
        userId: USER_1,
        orgId: ORG_1,
        conversationId: conv2,
        message: "Paralel lain",
      },
      {
        completer: new FakeAiCompleter({ reply: "Selesai conv2" }),
        now: () => fakeDbState.nowMs,
        loadMonthSummary: async () => SAMPLE_SUMMARY,
      },
    );
    expect(otherRes.reply).toBe("Selesai conv2");

    releaseTurn("Selesai conv1");
    await expect(firstPromise).resolves.toMatchObject({
      conversationId: conv1,
      reply: "Selesai conv1",
    });

    // Lock terlepas setelah selesai
    const nextRes = await runChatTurn(
      {
        userId: USER_1,
        orgId: ORG_1,
        conversationId: conv1,
        message: "Setelah lock lepas",
      },
      {
        completer: new FakeAiCompleter({ reply: "Lanjut" }),
        now: () => fakeDbState.nowMs,
        loadMonthSummary: async () => SAMPLE_SUMMARY,
      },
    );
    expect(nextRes.reply).toBe("Lanjut");
  });

  it("menolak AI belum terkonfigurasi dan HTTP non-loopback di produksi SEBELUM menulis DB", async () => {
    const unconfigured = new OpenAiCompatibleCompleter(() => undefined);
    await expect(
      runChatTurn(
        { userId: USER_1, orgId: ORG_1, message: "Halo" },
        {
          completer: unconfigured,
          loadMonthSummary: async () => SAMPLE_SUMMARY,
        },
      ),
    ).rejects.toMatchObject({
      name: "AiConfigError",
      reason: "unconfigured",
    });
    expect(fakeDbState.tables.ai_conversations).toHaveLength(0);

    const insecureProd = new OpenAiCompatibleCompleter((k) =>
      k === "AI_GATEWAY_URL"
        ? "http://gw.example/v1"
        : k === "NODE_ENV"
          ? "production"
          : undefined,
    );
    await expect(
      runChatTurn(
        { userId: USER_1, orgId: ORG_1, message: "Halo" },
        {
          completer: insecureProd,
          loadMonthSummary: async () => SAMPLE_SUMMARY,
        },
      ),
    ).rejects.toMatchObject({
      name: "AiConfigError",
      reason: "insecure_url",
    });
    expect(fakeDbState.tables.ai_conversations).toHaveLength(0);

    const insecureFake = new FakeAiCompleter({
      baseURL: "http://gw.example/v1",
      getEnv: (k) => (k === "NODE_ENV" ? "production" : undefined),
    });
    await expect(
      runChatTurn(
        { userId: USER_1, orgId: ORG_1, message: "Halo" },
        {
          completer: insecureFake,
          loadMonthSummary: async () => SAMPLE_SUMMARY,
        },
      ),
    ).rejects.toBeInstanceOf(AiConfigError);
    expect(fakeDbState.tables.ai_conversations).toHaveLength(0);
  });

  it("membungkus timeout / error gateway menjadi AiGatewayError dengan conversationId dan melepas lock", async () => {
    const convId = randomUUID();
    fakeDbState.tables.ai_conversations.push({
      id: convId,
      orgId: ORG_1,
      userId: USER_1,
      createdAt: new Date(fakeDbState.nowMs),
    });

    const timeoutCause = new DOMException("Timed out", "TimeoutError");
    const timeoutCompleter = new FakeAiCompleter({
      reply: () => {
        throw timeoutCause;
      },
    });

    try {
      await runChatTurn(
        {
          userId: USER_1,
          orgId: ORG_1,
          conversationId: convId,
          message: "Lambat",
        },
        {
          completer: timeoutCompleter,
          now: () => fakeDbState.nowMs,
          loadMonthSummary: async () => SAMPLE_SUMMARY,
        },
      );
      expect.unreachable("should throw AiGatewayError");
    } catch (err) {
      expect(err).toBeInstanceOf(AiGatewayError);
      expect((err as AiGatewayError).conversationId).toBe(convId);
      expect((err as AiGatewayError).cause).toBe(timeoutCause);
    }

    expect(
      fakeDbState.tables.ai_messages.filter((m) => m.role === "assistant"),
    ).toHaveLength(0);

    // Lock dilepas walaupun completer error
    const okCompleter = new FakeAiCompleter({ reply: "Pulih" });
    const recovered = await runChatTurn(
      {
        userId: USER_1,
        orgId: ORG_1,
        conversationId: convId,
        message: "Coba pesan lain",
      },
      {
        completer: okCompleter,
        now: () => fakeDbState.nowMs,
        loadMonthSummary: async () => SAMPLE_SUMMARY,
      },
    );
    expect(recovered.reply).toBe("Pulih");
  });

  it("menegakkan role membership dan validasi input di service", async () => {
    const completer = new FakeAiCompleter({ reply: "ok" });

    await expect(
      runChatTurn(
        { userId: OTHER_USER, orgId: ORG_1, message: "Halo" },
        { completer, loadMonthSummary: async () => SAMPLE_SUMMARY },
      ),
    ).rejects.toThrow(OrgScopeError);

    await expect(
      runChatTurn(
        { userId: USER_1, orgId: ORG_1, message: "   " },
        { completer, loadMonthSummary: async () => SAMPLE_SUMMARY },
      ),
    ).rejects.toMatchObject({
      name: "AiValidationError",
      code: "EMPTY_MESSAGE",
    });

    await expect(
      runChatTurn(
        {
          userId: USER_1,
          orgId: ORG_1,
          message: "a".repeat(AI_MAX_MESSAGE_LENGTH + 1),
        },
        { completer, loadMonthSummary: async () => SAMPLE_SUMMARY },
      ),
    ).rejects.toMatchObject({
      name: "AiValidationError",
      code: "MESSAGE_TOO_LONG",
    });

    await expect(
      runChatTurn(
        {
          userId: USER_1,
          orgId: ORG_1,
          conversationId: "not-a-uuid",
          message: "Halo",
        },
        { completer, loadMonthSummary: async () => SAMPLE_SUMMARY },
      ),
    ).rejects.toBeInstanceOf(AiValidationError);
  });

  it("membatasi riwayat prompt ke AI_HISTORY_DEFAULT_LIMIT (100) dengan pesan terbaru di akhir", async () => {
    const convId = randomUUID();
    fakeDbState.tables.ai_conversations.push({
      id: convId,
      orgId: ORG_1,
      userId: USER_1,
      createdAt: new Date(fakeDbState.nowMs - 200_000),
    });
    for (let i = 1; i <= 100; i++) {
      fakeDbState.tables.ai_messages.push({
        id: randomUUID(),
        conversationId: convId,
        orgId: ORG_1,
        role: i % 2 === 1 ? "user" : "assistant",
        content: `msg-${i}`,
        createdAt: new Date(fakeDbState.nowMs - (101 - i) * 1000),
      });
    }

    const completer = new FakeAiCompleter({ reply: "OK" });
    await runChatTurn(
      {
        userId: USER_1,
        orgId: ORG_1,
        conversationId: convId,
        message: "msg-101",
      },
      {
        completer,
        now: () => fakeDbState.nowMs,
        loadMonthSummary: async () => SAMPLE_SUMMARY,
      },
    );

    expect(completer.calls[0].messages).toHaveLength(100);
    expect(completer.calls[0].messages[0].content).toBe("msg-2");
    expect(completer.calls[0].messages[99].content).toBe("msg-101");
  });
});
