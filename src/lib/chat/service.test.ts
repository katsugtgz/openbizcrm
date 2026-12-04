import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SQL, getTableColumns, sql as drizzleSql } from "drizzle-orm";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";

type TableName =
  | "org_memberships"
  | "audit_logs"
  | "chat_conversations"
  | "chat_conversation_members"
  | "chat_messages"
  | "chat_voice_notes"
  | "drive_folders"
  | "drive_files";

type Row = Record<string, unknown>;
type JoinedRow = Partial<Record<TableName, Row>>;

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
  chat_conversations: buildColumnMap(schema.chatConversations),
  chat_conversation_members: buildColumnMap(schema.chatConversationMembers),
  chat_messages: buildColumnMap(schema.chatMessages),
  chat_voice_notes: buildColumnMap(schema.chatVoiceNotes),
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

function resolveCol(
  joined: JoinedRow,
  tableName: TableName,
  colName: string,
): unknown {
  const row = joined[tableName];
  if (!row) return undefined;
  const tsProp = TABLE_COLS[tableName].get(colName) ?? colName;
  return row[tsProp];
}

function evalPredicate(
  sqlText: string,
  params: unknown[],
  joined: JoinedRow,
  tables: typeof fakeDbState.tables,
): boolean {
  const expr = stripOuterParens(sqlText);
  if (!expr) return true;

  const orParts = splitTopLevel(expr, "or");
  if (orParts.length > 1) {
    return orParts.some((p) => evalPredicate(p, params, joined, tables));
  }
  const andParts = splitTopLevel(expr, "and");
  if (andParts.length > 1) {
    return andParts.every((p) => evalPredicate(p, params, joined, tables));
  }

  const paramAt = (idx: string) => params[Number(idx) - 1];

  // exists (select 1 from "chat_conversation_members" m2 where m2.conversation_id = "chat_conversations"."id" and m2.user_id = $2)
  let m =
    /^exists\s*\(\s*select\s+1\s+from\s+"chat_conversation_members"\s+m2\s+where\s+m2\.conversation_id\s*=\s*"chat_conversations"\."id"\s+and\s+m2\.user_id\s*=\s*\$(\d+)\s*\)$/i.exec(
      expr,
    );
  if (m) {
    const convId = joined.chat_conversations?.id;
    const targetUser = paramAt(m[1]);
    return tables.chat_conversation_members.some(
      (mem) => mem.conversationId === convId && mem.userId === targetUser,
    );
  }

  m = /^"([^"]+)"\."([^"]+)"\s+is\s+not\s+null$/i.exec(expr);
  if (m) return resolveCol(joined, m[1] as TableName, m[2]) != null;

  m = /^"([^"]+)"\."([^"]+)"\s+is\s+null$/i.exec(expr);
  if (m) return resolveCol(joined, m[1] as TableName, m[2]) == null;

  m = /^"([^"]+)"\."([^"]+)"\s*=\s*\$(\d+)$/i.exec(expr);
  if (m) {
    return (
      toComparable(resolveCol(joined, m[1] as TableName, m[2])) ===
      toComparable(paramAt(m[3]))
    );
  }

  m = /^"([^"]+)"\."([^"]+)"\s*<>\s*\$(\d+)$/i.exec(expr);
  if (m) {
    return (
      toComparable(resolveCol(joined, m[1] as TableName, m[2])) !==
      toComparable(paramAt(m[3]))
    );
  }

  m = /^"([^"]+)"\."([^"]+)"\s*>\s*\$(\d+)$/i.exec(expr);
  if (m) {
    const l = toComparable(resolveCol(joined, m[1] as TableName, m[2]));
    const r = toComparable(paramAt(m[3]));
    return l !== null && r !== null && l > r;
  }

  m = /^"([^"]+)"\."([^"]+)"\s*<\s*now\(\)$/i.exec(expr);
  if (m) {
    const l = toComparable(resolveCol(joined, m[1] as TableName, m[2]));
    return l !== null && (l as number) < Date.now();
  }

  m = /^"([^"]+)"\."([^"]+)"\s+in\s+\(([^)]+)\)$/i.exec(expr);
  if (m) {
    const val = toComparable(resolveCol(joined, m[1] as TableName, m[2]));
    const ids = m[3]
      .split(",")
      .map((t) => toComparable(paramAt(t.trim().slice(1))));
    return ids.includes(val);
  }

  throw new Error(`Unsupported predicate in chat fake DB: ${expr}`);
}

const fakeDbState = vi.hoisted(() => ({
  selectCount: 0,
  tables: {
    org_memberships: [] as Row[],
    audit_logs: [] as Row[],
    chat_conversations: [] as Row[],
    chat_conversation_members: [] as Row[],
    chat_messages: [] as Row[],
    chat_voice_notes: [] as Row[],
    drive_folders: [] as Row[],
    drive_files: [] as Row[],
  },
}));

function isTableObject(v: unknown): v is Parameters<typeof getTableConfig>[0] {
  if (!v || typeof v !== "object") return false;
  try {
    getTableConfig(v as never);
    return true;
  } catch {
    return false;
  }
}

function makeExecutor(tables: typeof fakeDbState.tables) {
  let msgSeq = 0;

  const exec = {
    async execute() {
      return [];
    },
    async transaction<T>(fn: (tx: never) => Promise<T>): Promise<T> {
      const snapshot = structuredClone(tables);
      try {
        return await fn(exec as never);
      } catch (err) {
        Object.assign(tables, snapshot);
        throw err;
      }
    },
    select(fields?: Record<string, unknown>) {
      fakeDbState.selectCount += 1;
      return {
        from(baseTable: Parameters<typeof getTableConfig>[0]) {
          const baseName = getTableConfig(baseTable).name as TableName;
          const joins: { tableName: TableName; onExpr: unknown }[] = [];
          let whereExpr: unknown;
          let groupExpr: unknown;
          let havingExpr: unknown;
          let orderExpr: unknown;
          let limitCount: number | undefined;

          const run = () => {
            let joinedRows: JoinedRow[] = tables[baseName].map((r) => ({
              [baseName]: r,
            }));

            for (const join of joins) {
              const { sql: onSql, params: onParams } = dialect.sqlToQuery(
                join.onExpr as never,
              );
              const eqMatch =
                /^"([^"]+)"\."([^"]+)"\s*=\s*"([^"]+)"\."([^"]+)"$/i.exec(
                  stripOuterParens(onSql),
                );
              if (!eqMatch || onParams.length > 0) {
                throw new Error(`Unsupported join condition: ${onSql}`);
              }
              const [, t1, c1, t2, c2] = eqMatch as unknown as [
                string,
                TableName,
                string,
                TableName,
                string,
              ];
              const nextRows: JoinedRow[] = [];
              for (const jr of joinedRows) {
                for (const candidate of tables[join.tableName]) {
                  const merged: JoinedRow = {
                    ...jr,
                    [join.tableName]: candidate,
                  };
                  if (
                    toComparable(resolveCol(merged, t1, c1)) ===
                    toComparable(resolveCol(merged, t2, c2))
                  ) {
                    nextRows.push(merged);
                  }
                }
              }
              joinedRows = nextRows;
            }

            if (whereExpr) {
              const { sql, params } = dialect.sqlToQuery(whereExpr as never);
              joinedRows = joinedRows.filter((jr) =>
                evalPredicate(sql, params, jr, tables),
              );
            }

            if (fields && "used" in fields) {
              const sum = joinedRows.reduce(
                (acc, jr) => acc + Number(jr[baseName]?.sizeBytes ?? 0),
                0,
              );
              return [{ used: sum }];
            }

            if (groupExpr) {
              const { sql: groupSql } = dialect.sqlToQuery(
                (groupExpr instanceof SQL
                  ? groupExpr
                  : drizzleSql`${groupExpr}`) as never,
              );
              const gm = /^"([^"]+)"\."([^"]+)"$/i.exec(
                stripOuterParens(groupSql),
              );
              if (!gm) throw new Error(`Unsupported groupBy: ${groupSql}`);
              const gTable = gm[1] as TableName;
              const gCol = gm[2];
              const groups = new Map<unknown, JoinedRow[]>();
              for (const jr of joinedRows) {
                const key = resolveCol(jr, gTable, gCol);
                const list = groups.get(key) ?? [];
                list.push(jr);
                groups.set(key, list);
              }
              let groupEntries = [...groups.values()];
              if (havingExpr) {
                // openDirect uses: count(distinct userId) = 2 and count(*) = 2
                groupEntries = groupEntries.filter((g) => {
                  const distinctUsers = new Set(
                    g.map((jr) => jr.chat_conversation_members?.userId),
                  );
                  return distinctUsers.size === 2 && g.length === 2;
                });
              }
              let groupedOut = groupEntries.map((g) => {
                const head = g[0];
                if (!fields) return head[baseName]!;
                const out: Row = {};
                for (const [alias, spec] of Object.entries(fields)) {
                  if (isTableObject(spec)) {
                    const tn = getTableConfig(spec).name as TableName;
                    out[alias] = head[tn];
                  } else if (alias === "memberCount") {
                    out[alias] = g.length;
                  }
                }
                return out;
              });
              if (orderExpr) {
                const { sql } = dialect.sqlToQuery(orderExpr as never);
                const om = /"([^"]+)"\."([^"]+)"\s+(asc|desc)/i.exec(sql);
                if (om) {
                  const prop =
                    TABLE_COLS[om[1] as TableName].get(om[2]) ?? om[2];
                  const dir = om[3].toLowerCase() === "desc" ? -1 : 1;
                  groupedOut.sort((a, b) => {
                    const av = toComparable(
                      (a.c as Row | undefined)?.[prop] ?? a[prop],
                    );
                    const bv = toComparable(
                      (b.c as Row | undefined)?.[prop] ?? b[prop],
                    );
                    if (av === bv) return 0;
                    return (av! < bv! ? -1 : 1) * dir;
                  });
                }
              }
              if (limitCount !== undefined) {
                groupedOut = groupedOut.slice(0, limitCount);
              }
              return groupedOut;
            }

            if (orderExpr) {
              const { sql } = dialect.sqlToQuery(orderExpr as never);
              const om = /"([^"]+)"\."([^"]+)"\s+(asc|desc)/i.exec(sql);
              if (om) {
                const tn = om[1] as TableName;
                const prop = TABLE_COLS[tn].get(om[2]) ?? om[2];
                const dir = om[3].toLowerCase() === "desc" ? -1 : 1;
                joinedRows.sort((a, b) => {
                  const av = toComparable(a[tn]?.[prop]);
                  const bv = toComparable(b[tn]?.[prop]);
                  if (av === bv) return 0;
                  return (av! < bv! ? -1 : 1) * dir;
                });
              }
            }

            if (limitCount !== undefined) {
              joinedRows = joinedRows.slice(0, limitCount);
            }

            if (!fields) {
              return joinedRows.map((jr) => jr[baseName]!);
            }

            const allTables: [TableName, Record<string, unknown>][] = [
              ["org_memberships", getTableColumns(schema.orgMemberships)],
              ["audit_logs", getTableColumns(schema.auditLogs)],
              ["chat_conversations", getTableColumns(schema.chatConversations)],
              [
                "chat_conversation_members",
                getTableColumns(schema.chatConversationMembers),
              ],
              ["chat_messages", getTableColumns(schema.chatMessages)],
              ["chat_voice_notes", getTableColumns(schema.chatVoiceNotes)],
              ["drive_folders", getTableColumns(schema.driveFolders)],
              ["drive_files", getTableColumns(schema.driveFiles)],
            ];

            return joinedRows.map((jr) => {
              const out: Row = {};
              for (const [alias, col] of Object.entries(fields)) {
                for (const [tn, cols] of allTables) {
                  const match = Object.entries(cols).find(
                    ([, c]) => c === col,
                  )?.[0];
                  if (match) {
                    out[alias] = jr[tn]?.[match];
                    break;
                  }
                }
              }
              return out;
            });
          };

          const builder = {
            innerJoin(
              table: Parameters<typeof getTableConfig>[0],
              onExpr: unknown,
            ) {
              joins.push({
                tableName: getTableConfig(table).name as TableName,
                onExpr,
              });
              return builder;
            },
            where(expr: unknown) {
              whereExpr = expr;
              return builder;
            },
            groupBy(expr: unknown) {
              groupExpr = expr;
              return builder;
            },
            having(expr: unknown) {
              havingExpr = expr;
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
          let doNothing = false;
          let committed = false;

          const apply = () => {
            if (committed) return [];
            committed = true;
            const accepted: Row[] = [];
            for (const v of list) {
              msgSeq += 1;
              const now = new Date(Date.now() + msgSeq);
              const row: Row =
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
                  : tableName === "chat_conversations"
                    ? {
                        id: randomUUID(),
                        name: null,
                        createdAt: now,
                        ...v,
                      }
                    : tableName === "chat_conversation_members"
                      ? {
                          id: randomUUID(),
                          joinedAt: now,
                          ...v,
                        }
                      : tableName === "chat_messages"
                        ? {
                            id: randomUUID(),
                            clientMsgId: null,
                            createdAt: now,
                            ...v,
                          }
                        : {
                            id: randomUUID(),
                            createdAt: now,
                            ...v,
                          };

              if (doNothing && tableName === "chat_messages") {
                const conflict =
                  row.clientMsgId != null &&
                  tables.chat_messages.some(
                    (existing) =>
                      existing.conversationId === row.conversationId &&
                      existing.clientMsgId === row.clientMsgId,
                  );
                if (conflict) continue;
              }
              if (doNothing && tableName === "chat_voice_notes") {
                const conflict = tables.chat_voice_notes.some(
                  (existing) => existing.messageId === row.messageId,
                );
                if (conflict) continue;
              }

              tables[tableName].push(row);
              accepted.push(row);
            }
            return accepted;
          };

          const builder = {
            onConflictDoNothing() {
              doNothing = true;
              return builder;
            },
            returning() {
              return Promise.resolve(apply());
            },
            then(resolve: (v: unknown) => unknown) {
              return Promise.resolve(apply()).then(resolve);
            },
          };
          return builder;
        },
      };
    },
    update(table: Parameters<typeof getTableConfig>[0]) {
      const tableName = getTableConfig(table).name as TableName;
      return {
        set(patch: Row) {
          let whereExpr: unknown;
          const apply = () => {
            const { sql, params } = whereExpr
              ? dialect.sqlToQuery(whereExpr as never)
              : { sql: "", params: [] };
            const updated: Row[] = [];
            for (const row of tables[tableName]) {
              if (
                !whereExpr ||
                evalPredicate(sql, params, { [tableName]: row }, tables)
              ) {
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
      return {
        where(expr: unknown) {
          const apply = () => {
            const { sql, params } = dialect.sqlToQuery(expr as never);
            const kept: Row[] = [];
            const removed: Row[] = [];
            for (const row of tables[tableName]) {
              if (evalPredicate(sql, params, { [tableName]: row }, tables)) {
                removed.push(row);
              } else {
                kept.push(row);
              }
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
import { ValidationError } from "@/lib/safe-redirect-error";
import { InMemoryObjectStore, R2ObjectStore } from "@/lib/drive/storage";
import { DriveConfigError } from "@/lib/drive/service";
import { resetRealtimeClient } from "./realtime";
import { VoiceValidationError } from "./voice-validation";
import {
  ChatError,
  VoiceReuploadError,
  createGroup,
  listConversations,
  listConversationsWithPeers,
  listVoiceAttachments,
  openDirect,
  presignVoiceNote,
  sendMessage,
  sendVoiceNote,
} from "./service";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "99999999-9999-4999-8999-999999999999";
const USER_1 = "22222222-2222-4222-8222-222222222222";
const USER_2 = "33333333-3333-4333-8333-333333333333";
const USER_3 = "44444444-4444-4444-8444-444444444444";
const USER_4 = "55555555-5555-4555-8555-555555555555";
const OUTSIDER = "66666666-6666-4666-8666-666666666666";

const publishSpy = vi.fn(async () => {});

beforeEach(() => {
  fakeDbState.selectCount = 0;
  fakeDbState.tables.org_memberships = [
    { id: randomUUID(), orgId: ORG_A, userId: USER_1, role: "member" },
    { id: randomUUID(), orgId: ORG_A, userId: USER_2, role: "member" },
    { id: randomUUID(), orgId: ORG_A, userId: USER_3, role: "member" },
    { id: randomUUID(), orgId: ORG_A, userId: USER_4, role: "member" },
    { id: randomUUID(), orgId: ORG_B, userId: OUTSIDER, role: "owner" },
  ];
  fakeDbState.tables.audit_logs = [];
  fakeDbState.tables.chat_conversations = [];
  fakeDbState.tables.chat_conversation_members = [];
  fakeDbState.tables.chat_messages = [];
  fakeDbState.tables.chat_voice_notes = [];
  fakeDbState.tables.drive_folders = [];
  fakeDbState.tables.drive_files = [];

  publishSpy.mockReset();
  process.env.ABLY_API_KEY = "test:key";
  resetRealtimeClient(async () => ({
    channels: {
      get: () => ({ publish: publishSpy }),
    },
  }));
});

describe("listConversations and listConversationsWithPeers", () => {
  it("rejects non-org-member in listConversations", async () => {
    await expect(listConversations(OUTSIDER, ORG_A)).rejects.toThrow(
      OrgScopeError,
    );
  });

  it("batches peer lookup in constant queries regardless of direct conversation count", async () => {
    const d1 = await openDirect(USER_1, ORG_A, USER_2);
    const g1 = await createGroup(USER_1, ORG_A, {
      name: "Tim",
      memberUserIds: [USER_2, USER_3],
    });

    fakeDbState.selectCount = 0;
    const withOneDirect = await listConversationsWithPeers(USER_1, ORG_A);
    const queriesForOne = fakeDbState.selectCount;

    expect(withOneDirect.find((c) => c.id === d1.conversationId)?.peerUserIds).toEqual([
      USER_2,
    ]);
    expect(withOneDirect.find((c) => c.id === g1.id)?.peerUserIds).toEqual([]);

    const d2 = await openDirect(USER_1, ORG_A, USER_3);
    const d3 = await openDirect(USER_1, ORG_A, USER_4);

    fakeDbState.selectCount = 0;
    const withThreeDirect = await listConversationsWithPeers(USER_1, ORG_A);
    const queriesForThree = fakeDbState.selectCount;

    // Constant number of SELECTs (no N+1 per direct conversation)
    expect(queriesForThree).toBe(queriesForOne);
    expect(withThreeDirect.find((c) => c.id === d1.conversationId)?.peerUserIds).toEqual([
      USER_2,
    ]);
    expect(withThreeDirect.find((c) => c.id === d2.conversationId)?.peerUserIds).toEqual([
      USER_3,
    ]);
    expect(withThreeDirect.find((c) => c.id === d3.conversationId)?.peerUserIds).toEqual([
      USER_4,
    ]);
  });
});

describe("voice note lifecycle (presignVoiceNote, sendVoiceNote, listVoiceAttachments)", () => {
  it("presignVoiceNote validates MIME/size with VoiceValidationError and delegates to ObjectStore", async () => {
    const store = new InMemoryObjectStore();
    await expect(
      presignVoiceNote(
        USER_1,
        ORG_A,
        { fileName: "bad.wav", mimeType: "text/html", sizeBytes: 100 },
        store,
      ),
    ).rejects.toThrow(VoiceValidationError);

    try {
      await presignVoiceNote(
        USER_1,
        ORG_A,
        { fileName: "bad.wav", mimeType: "text/html", sizeBytes: 100 },
        store,
      );
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
    }

    const res = await presignVoiceNote(
      USER_1,
      ORG_A,
      { fileName: "voice.webm", mimeType: "audio/webm;codecs=opus", sizeBytes: 512 },
      store,
    );
    expect(res.contentType).toBe("audio/webm");
    expect(res.uploadUrl).toContain(res.key);
  });

  it("sendVoiceNote enforces validation, conversation existence, membership, ownership, and reupload signals", async () => {
    const store = new InMemoryObjectStore();
    const { conversationId } = await openDirect(USER_1, ORG_A, USER_2);

    // Invalid inputs
    await expect(
      sendVoiceNote(
        USER_1,
        ORG_A,
        { conversationId: "", fileId: "f1", durationSec: 3, clientMsgId: "k1" },
        store,
      ),
    ).rejects.toThrow(VoiceValidationError);

    // Non-existent / cross-org conversation -> NotFoundError (NOT VoiceReuploadError)
    await expect(
      sendVoiceNote(
        USER_1,
        ORG_A,
        {
          conversationId: randomUUID(),
          fileId: "f1",
          durationSec: 3,
          clientMsgId: "k1",
        },
        store,
      ),
    ).rejects.toThrow(NotFoundError);

    // Org member not in conversation -> ChatError
    await expect(
      sendVoiceNote(
        USER_3,
        ORG_A,
        { conversationId, fileId: "f1", durationSec: 3, clientMsgId: "k1" },
        store,
      ),
    ).rejects.toThrow(ChatError);

    // Unconfigured R2ObjectStore -> DriveConfigError (NOT VoiceReuploadError)
    const unconfigured = new R2ObjectStore(() => {
      throw new DriveConfigError("Konfigurasi drive (R2) belum lengkap.");
    });
    await expect(
      sendVoiceNote(
        USER_1,
        ORG_A,
        {
          conversationId,
          fileId: randomUUID(),
          durationSec: 3,
          clientMsgId: "k1",
        },
        unconfigured,
      ),
    ).rejects.toThrow(DriveConfigError);

    // Missing upload reservation -> VoiceReuploadError
    await expect(
      sendVoiceNote(
        USER_1,
        ORG_A,
        {
          conversationId,
          fileId: randomUUID(),
          durationSec: 3,
          clientMsgId: "k1",
        },
        store,
      ),
    ).rejects.toThrow(VoiceReuploadError);

    // Size mismatch -> VoiceReuploadError + deletes object/row
    const badPresign = await presignVoiceNote(
      USER_1,
      ORG_A,
      { fileName: "v1.webm", mimeType: "audio/webm", sizeBytes: 100 },
      store,
    );
    store.put(badPresign.key, 999);
    await expect(
      sendVoiceNote(
        USER_1,
        ORG_A,
        {
          conversationId,
          fileId: badPresign.fileId,
          durationSec: 3,
          clientMsgId: "k1",
        },
        store,
      ),
    ).rejects.toThrow(VoiceReuploadError);
    expect(store.has(badPresign.key)).toBe(false);

    // File belonging to another user -> VoiceValidationError
    const otherPresign = await presignVoiceNote(
      USER_2,
      ORG_A,
      { fileName: "other.webm", mimeType: "audio/webm", sizeBytes: 100 },
      store,
    );
    store.put(otherPresign.key, 100);
    await expect(
      sendVoiceNote(
        USER_1,
        ORG_A,
        {
          conversationId,
          fileId: otherPresign.fileId,
          durationSec: 3,
          clientMsgId: "k-stolen",
        },
        store,
      ),
    ).rejects.toThrow(VoiceValidationError);
  });

  it("sendVoiceNote happy path, idempotent retry, conflict rejection, and listVoiceAttachments isolation", async () => {
    const store = new InMemoryObjectStore();
    const { conversationId } = await openDirect(USER_1, ORG_A, USER_2);
    const otherConv = await openDirect(USER_1, ORG_A, USER_3);

    const p1 = await presignVoiceNote(
      USER_1,
      ORG_A,
      { fileName: "v1.webm", mimeType: "audio/webm", sizeBytes: 320 },
      store,
    );
    store.put(p1.key, 320, "audio/webm");

    const msg = await sendVoiceNote(
      USER_1,
      ORG_A,
      {
        conversationId,
        fileId: p1.fileId,
        durationSec: 12,
        clientMsgId: "voice-key-1",
      },
      store,
    );
    expect(msg.body).toContain("0:12");
    expect(fakeDbState.tables.chat_voice_notes).toHaveLength(1);
    expect(fakeDbState.tables.audit_logs.at(-1)?.metadata).toEqual({
      conversationId,
      voice: true,
    });

    await vi.waitFor(() => expect(publishSpy).toHaveBeenCalledTimes(1));

    // Retry with same clientMsgId, duration, and fileId -> returns winner WITHOUT re-publishing
    const retry = await sendVoiceNote(
      USER_1,
      ORG_A,
      {
        conversationId,
        fileId: p1.fileId,
        durationSec: 12,
        clientMsgId: "voice-key-1",
      },
      store,
    );
    expect(retry.id).toBe(msg.id);
    expect(publishSpy).toHaveBeenCalledTimes(1);

    // Same clientMsgId with different duration -> ChatError
    await expect(
      sendVoiceNote(
        USER_1,
        ORG_A,
        {
          conversationId,
          fileId: p1.fileId,
          durationSec: 99,
          clientMsgId: "voice-key-1",
        },
        store,
      ),
    ).rejects.toThrow(ChatError);

    // Same clientMsgId + same duration with different fileId -> ChatError
    const p2 = await presignVoiceNote(
      USER_1,
      ORG_A,
      { fileName: "v2.webm", mimeType: "audio/webm", sizeBytes: 320 },
      store,
    );
    store.put(p2.key, 320, "audio/webm");
    await expect(
      sendVoiceNote(
        USER_1,
        ORG_A,
        {
          conversationId,
          fileId: p2.fileId,
          durationSec: 12,
          clientMsgId: "voice-key-1",
        },
        store,
      ),
    ).rejects.toThrow(ChatError);

    // Voice note in another conversation in same org
    const otherMsg = await sendVoiceNote(
      USER_1,
      ORG_A,
      {
        conversationId: otherConv.conversationId,
        fileId: p2.fileId,
        durationSec: 5,
        clientMsgId: "voice-key-other",
      },
      store,
    );
    // Plain text message in conversationId
    const textMsg = await sendMessage(
      USER_2,
      ORG_A,
      conversationId,
      "teks biasa",
    );

    // Empty messageIds -> zero DB queries
    fakeDbState.selectCount = 0;
    const emptyMap = await listVoiceAttachments(
      USER_1,
      ORG_A,
      conversationId,
      [],
      store,
    );
    expect(emptyMap.size).toBe(0);
    expect(fakeDbState.selectCount).toBe(0);

    // Non-member rejected
    await expect(
      listVoiceAttachments(USER_3, ORG_A, conversationId, [msg.id], store),
    ).rejects.toThrow(ChatError);

    // Only voice notes belonging to conversationId are returned (no cross-conv leak)
    const map = await listVoiceAttachments(
      USER_2,
      ORG_A,
      conversationId,
      [msg.id, textMsg.id, otherMsg.id],
      store,
    );
    expect(map.size).toBe(1);
    expect(map.get(msg.id)).toEqual({
      url: expect.stringContaining(p1.key),
      durationSec: 12,
    });
    expect(map.has(otherMsg.id)).toBe(false);

    // Unconfigured R2ObjectStore degrades gracefully to empty Map
    const unconfigured = new R2ObjectStore(() => {
      throw new DriveConfigError("Konfigurasi drive (R2) belum lengkap.");
    });
    const degraded = await listVoiceAttachments(
      USER_1,
      ORG_A,
      conversationId,
      [msg.id],
      unconfigured,
    );
    expect(degraded.size).toBe(0);
  });
});
