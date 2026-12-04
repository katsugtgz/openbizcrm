import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { WhatsappAutoReplyRule } from "@/db/schema";

const dialect = new PgDialect();

const fake = vi.hoisted(() => {
  const rules: WhatsappAutoReplyRule[] = [];
  const locks: Array<{ sql: string; params: unknown[] }> = [];
  let selects = 0;
  let txCount = 0;
  let seq = 0;

  const matchesCondition = (
    rule: WhatsappAutoReplyRule,
    cond: SQL | undefined,
  ): boolean => {
    if (!cond) return true;
    const { sql, params } = new PgDialect().sqlToQuery(cond);
    if (sql.includes('"id"') && sql.includes('"org_id"')) {
      return rule.id === params[0] && rule.orgId === params[1];
    }
    if (sql.includes('"org_id"') && sql.includes('"is_active"')) {
      return rule.orgId === params[0] && rule.isActive === params[1];
    }
    if (sql.includes('"org_id"')) {
      return rule.orgId === params[0];
    }
    if (sql.includes('"id"')) {
      return rule.id === params[0];
    }
    return true;
  };

  const sortRules = (list: WhatsappAutoReplyRule[]) =>
    [...list].sort(
      (a, b) =>
        a.priority - b.priority ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    );

  const makeSelect = (fields?: Record<string, unknown>) => ({
    from: () => ({
      where: (cond?: SQL) => {
        const filtered = rules.filter((r) => matchesCondition(r, cond));
        if (fields && "n" in fields) {
          return Promise.resolve([{ n: filtered.length }]);
        }
        return {
          orderBy: async () => sortRules(filtered),
          limit: () => ({
            for: async () => filtered.slice(0, 1),
            then: (
              done: (v: WhatsappAutoReplyRule[]) => unknown,
              fail?: (e: unknown) => unknown,
            ) => Promise.resolve(filtered.slice(0, 1)).then(done, fail),
          }),
          then: (
            done: (v: WhatsappAutoReplyRule[]) => unknown,
            fail?: (e: unknown) => unknown,
          ) => Promise.resolve(filtered).then(done, fail),
        };
      },
    }),
  });

  return {
    rules,
    locks,
    get selects() {
      return selects;
    },
    get txCount() {
      return txCount;
    },
    reset() {
      rules.length = 0;
      locks.length = 0;
      selects = 0;
      txCount = 0;
      seq = 0;
    },
    db: {
      select: (fields?: Record<string, unknown>) => {
        selects += 1;
        return makeSelect(fields);
      },
      transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        txCount += 1;
        const snapshot = rules.map((r) => ({ ...r }));
        const tx = {
          execute: async (query: SQL) => {
            locks.push(new PgDialect().sqlToQuery(query));
          },
          select: (fields?: Record<string, unknown>) => makeSelect(fields),
          insert: () => ({
            values: (val: Record<string, unknown>) => ({
              returning: async () => {
                const now = new Date(1_700_000_000_000 + ++seq * 1000);
                const row: WhatsappAutoReplyRule = {
                  id: `rule-${seq}`,
                  orgId: val.orgId as string,
                  keyword: val.keyword as string,
                  matchType:
                    (val.matchType as WhatsappAutoReplyRule["matchType"]) ??
                    "contains",
                  reply: val.reply as string,
                  priority: (val.priority as number) ?? 100,
                  isActive: (val.isActive as boolean) ?? true,
                  createdAt: now,
                  updatedAt: now,
                };
                rules.push(row);
                return [row];
              },
            }),
          }),
          update: () => ({
            set: (patch: Partial<WhatsappAutoReplyRule>) => ({
              where: (cond?: SQL) => ({
                returning: async () => {
                  const idx = rules.findIndex((r) =>
                    matchesCondition(r, cond),
                  );
                  if (idx < 0) return [];
                  rules[idx] = { ...rules[idx]!, ...patch };
                  return [rules[idx]!];
                },
              }),
            }),
          }),
          delete: () => ({
            where: async (cond?: SQL) => {
              for (let i = rules.length - 1; i >= 0; i--) {
                if (matchesCondition(rules[i]!, cond)) {
                  rules.splice(i, 1);
                }
              }
            },
          }),
        };
        try {
          return await run(tx);
        } catch (err) {
          rules.splice(0, rules.length, ...snapshot);
          throw err;
        }
      },
    },
  };
});

vi.mock("@/db", () => ({ db: fake.db }));
vi.mock("@/lib/org-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/org-scope")>();
  return {
    ...actual,
    requireOrgRole: vi.fn(async () => ({ role: "admin" as const })),
  };
});
vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: vi.fn(async () => ({})),
}));

import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  MAX_AUTO_REPLY_RULES,
  createAutoReplyRule,
  deleteAutoReplyRule,
  findAutoReply,
  listAutoReplyRules,
  updateAutoReplyRule,
} from "./auto-reply";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const USER = "22222222-2222-4222-8222-222222222222";

function seedRule(
  over: Partial<WhatsappAutoReplyRule> = {},
): WhatsappAutoReplyRule {
  const now = new Date(1_700_000_000_000 + fake.rules.length * 1000);
  const row: WhatsappAutoReplyRule = {
    id: `seed-${fake.rules.length + 1}`,
    orgId: ORG,
    keyword: "harga",
    matchType: "contains",
    reply: "Cek katalog kami.",
    priority: 100,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
  fake.rules.push(row);
  return row;
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.reset();
  expect(dialect).toBeDefined();
});

describe("auto-reply advisory lock isolation", () => {
  it("CRUD uses wa-rules:{orgId} lock key instead of wa:{orgId}", async () => {
    const created = await createAutoReplyRule(USER, ORG, {
      keyword: "halo",
      matchType: "contains",
      reply: "Hai!",
    });
    await updateAutoReplyRule(USER, ORG, created.id, { reply: "Halo juga!" });
    await deleteAutoReplyRule(USER, ORG, created.id);

    expect(fake.locks).toHaveLength(3);
    for (const lock of fake.locks) {
      expect(lock.params).toEqual([`wa-rules:${ORG}`]);
      expect(lock.params).not.toEqual([`wa:${ORG}`]);
    }
  });
});

describe("createAutoReplyRule / listAutoReplyRules", () => {
  it("requires admin, trims fields, sets defaults, writes audit", async () => {
    const created = await createAutoReplyRule(USER, ORG, {
      keyword: "  jam buka  ",
      matchType: "exact",
      reply: "  08:00 - 17:00  ",
    });
    expect(requireOrgRole).toHaveBeenCalledExactlyOnceWith(USER, ORG, "admin");
    expect(created).toMatchObject({
      orgId: ORG,
      keyword: "jam buka",
      matchType: "exact",
      reply: "08:00 - 17:00",
      priority: 100,
      isActive: true,
    });
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "whatsapp.autoreply.create",
      entity: "whatsapp_auto_reply_rule",
      entityId: created.id,
      metadata: { keyword: "jam buka", matchType: "exact" },
    });

    const listed = await listAutoReplyRules(USER, ORG);
    expect(listed.map((r) => r.id)).toEqual([created.id]);
  });

  it("rejects invalid/ReDoS regex before opening a transaction", async () => {
    await expect(
      createAutoReplyRule(USER, ORG, {
        keyword: "(a+)+$",
        matchType: "regex",
        reply: "x",
      }),
    ).rejects.toThrow(/tidak aman/);
    expect(fake.txCount).toBe(0);
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("enforces MAX_AUTO_REPLY_RULES per org without blocking other orgs", async () => {
    for (let i = 0; i < MAX_AUTO_REPLY_RULES; i++) {
      seedRule({ orgId: ORG, keyword: `kw-${i}` });
    }
    await expect(
      createAutoReplyRule(USER, ORG, {
        keyword: "overflow",
        matchType: "exact",
        reply: "x",
      }),
    ).rejects.toThrow(String(MAX_AUTO_REPLY_RULES));

    const otherOrgRule = await createAutoReplyRule(USER, OTHER_ORG, {
      keyword: "masih-bisa",
      matchType: "exact",
      reply: "ok",
    });
    expect(otherOrgRule.orgId).toBe(OTHER_ORG);
  });
});

describe("updateAutoReplyRule / deleteAutoReplyRule", () => {
  it("update validates merged input, enforces org scope, and writes audit", async () => {
    const existing = seedRule({
      orgId: ORG,
      keyword: "(a+)+",
      matchType: "contains",
    });
    const other = seedRule({ orgId: OTHER_ORG, keyword: "lain" });

    // Cross-org target must throw NotFoundError.
    await expect(
      updateAutoReplyRule(USER, ORG, other.id, { reply: "hack" }),
    ).rejects.toThrow(NotFoundError);

    // Switching matchType to regex on an unsafe keyword fails merged validation.
    await expect(
      updateAutoReplyRule(USER, ORG, existing.id, { matchType: "regex" }),
    ).rejects.toThrow(/tidak aman/);

    const updated = await updateAutoReplyRule(USER, ORG, existing.id, {
      keyword: "  promo  ",
      isActive: false,
      priority: 10,
    });
    expect(updated).toMatchObject({
      id: existing.id,
      keyword: "promo",
      isActive: false,
      priority: 10,
    });
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "whatsapp.autoreply.update",
      entityId: existing.id,
    });
  });

  it("delete enforces org scope, removes rule, and audits keyword", async () => {
    const target = seedRule({ orgId: ORG, keyword: "hapus-ini" });
    const other = seedRule({ orgId: OTHER_ORG, keyword: "org-lain" });

    await expect(
      deleteAutoReplyRule(USER, ORG, other.id),
    ).rejects.toThrow(NotFoundError);

    await deleteAutoReplyRule(USER, ORG, target.id);
    expect(fake.rules.map((r) => r.id)).toEqual([other.id]);
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "whatsapp.autoreply.delete",
      entityId: target.id,
      metadata: { keyword: "hapus-ini" },
    });
  });
});

describe("findAutoReply (system-level evaluation)", () => {
  it("skips DB query on blank text and skips requireOrgRole", async () => {
    seedRule({ keyword: "halo", reply: "Hai" });
    expect(await findAutoReply(ORG, "   \n  ")).toBeNull();
    expect(fake.selects).toBe(0);
    expect(requireOrgRole).not.toHaveBeenCalled();
  });

  it("matches active org rules by priority (literal and regex) and ignores inactive/other org", async () => {
    seedRule({
      id: "other-org",
      orgId: OTHER_ORG,
      keyword: "harga",
      priority: 1,
      reply: "salah org",
    });
    seedRule({
      id: "inactive",
      orgId: ORG,
      keyword: "harga",
      priority: 1,
      isActive: false,
      reply: "nonaktif",
    });
    seedRule({
      id: "fallback",
      orgId: ORG,
      keyword: "order",
      matchType: "contains",
      priority: 50,
      reply: "Format order umum",
    });
    seedRule({
      id: "regex-specific",
      orgId: ORG,
      keyword: "^order\\s+#?\\d+$",
      matchType: "regex",
      priority: 10,
      reply: "Cek status order Anda",
    });

    expect(await findAutoReply(ORG, "ORDER #42")).toEqual({
      ruleId: "regex-specific",
      reply: "Cek status order Anda",
    });
    expect(await findAutoReply(ORG, "cara order kak")).toEqual({
      ruleId: "fallback",
      reply: "Format order umum",
    });
    expect(await findAutoReply(ORG, "harga paket")).toBeNull();
    expect(requireOrgRole).not.toHaveBeenCalled();
  });
});
