import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { whatsappOutbox, whatsappSessions } from "@/db/schema";

type Row = Record<string, unknown>;

const fake = vi.hoisted(() => {
  const contacts: Array<{ id: string; name: string; phone: string | null }> =
    [];
  const locks: Array<{ sql: string; params: unknown[] }> = [];
  const outbox: Row[] = [];
  const outboxInsertSizes: number[] = [];
  let sessionStatus = "connected";
  let txCount = 0;
  let seq = 0;

  return {
    contacts,
    locks,
    outbox,
    outboxInsertSizes,
    get sessionStatus() {
      return sessionStatus;
    },
    set sessionStatus(s: string) {
      sessionStatus = s;
    },
    get txCount() {
      return txCount;
    },
    reset() {
      contacts.length = 0;
      locks.length = 0;
      outbox.length = 0;
      outboxInsertSizes.length = 0;
      sessionStatus = "connected";
      txCount = 0;
      seq = 0;
    },
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async (n: number) => contacts.slice(0, n),
            }),
          }),
        }),
      }),
      transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        txCount += 1;
        const snapshotLen = outbox.length;
        const tx = {
          execute: async (query: SQL) => {
            locks.push(new PgDialect().sqlToQuery(query));
          },
          select: () => ({
            from: () => ({
              where: () => ({
                limit: () => ({
                  for: async () => [{ id: "session-1", status: sessionStatus }],
                }),
              }),
            }),
          }),
          insert: (table: unknown) => ({
            values: (values: Row | Row[]) => {
              const list = Array.isArray(values) ? values : [values];
              if (table === whatsappSessions) {
                return {
                  onConflictDoNothing: () => ({
                    returning: async () => [],
                  }),
                };
              }
              return {
                returning: async () => {
                  const inserted = list.map((item) => ({
                    id: `outbox-${++seq}`,
                    status: "queued",
                    attempts: 0,
                    lastError: null,
                    sentAt: null,
                    claimedAt: null,
                    createdAt: new Date(),
                    ...item,
                  }));
                  if (table === whatsappOutbox) {
                    outboxInsertSizes.push(inserted.length);
                    outbox.push(...inserted);
                  }
                  return inserted;
                },
              };
            },
          }),
        };
        try {
          return await run(tx);
        } catch (err) {
          outbox.length = snapshotLen;
          throw err;
        }
      },
    },
  };
});

vi.mock("@/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db")>();
  return {
    ...actual,
    db: fake.db,
  };
});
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

import { requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { maskPhone } from "./service";
import {
  BLAST_AUDIT_PHONE_SAMPLE,
  BLAST_DEFAULT_RATE_PER_MINUTE,
  BLAST_MAX_RECIPIENTS,
  blastIntervalMs,
  listBlastContacts,
  planBlast,
  sendBlast,
} from "./blast";
import * as blastModule from "./blast";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  fake.reset();
});

describe("blast surface pruning & pure helpers", () => {
  it("dead chunkArray and maskedPhoneSample helpers are removed", () => {
    expect("chunkArray" in blastModule).toBe(false);
    expect("maskedPhoneSample" in blastModule).toBe(false);
  });

  it("20/menit -> interval 3000ms; estimasi (n-1)*interval", () => {
    expect(blastIntervalMs(20)).toBe(3000);
    expect(blastIntervalMs(BLAST_DEFAULT_RATE_PER_MINUTE)).toBe(3000);
    expect(planBlast(4, 20)).toEqual({
      intervalMs: 3000,
      estimatedTotalMs: 9000,
    });
    expect(planBlast(1, 20).estimatedTotalMs).toBe(0);
    expect(planBlast(0, 20).estimatedTotalMs).toBe(0);
  });

  it("menolak laju <= 0 / bukan angka dan jumlah negatif", () => {
    expect(() => blastIntervalMs(0)).toThrow("> 0");
    expect(() => blastIntervalMs(-5)).toThrow("> 0");
    expect(() => blastIntervalMs(Number.NaN)).toThrow("> 0");
    expect(() => planBlast(-1, 20)).toThrow(">= 0");
    expect(() => planBlast(1.5, 20)).toThrow(">= 0");
  });
});

describe("listBlastContacts (admin guard & normalization)", () => {
  it("requires admin role, trims phones, and filters blank phone strings", async () => {
    fake.contacts.push(
      { id: "c-1", name: "Ani", phone: "  08123456789  " },
      { id: "c-2", name: "Budi", phone: "   " },
      { id: "c-3", name: "Citra", phone: "+62811111111" },
    );

    const list = await listBlastContacts(USER, ORG);
    expect(requireOrgRole).toHaveBeenCalledExactlyOnceWith(USER, ORG, "admin");
    expect(list).toEqual([
      { id: "c-1", name: "Ani", phone: "08123456789" },
      { id: "c-3", name: "Citra", phone: "+62811111111" },
    ]);
  });
});

describe("sendBlast (real atomic enqueueWhatsappBatch)", () => {
  it("antre semua penerima dalam 1 tx, 1 lock, 1 multi-row insert, dan audit bersampel samar", async () => {
    const recipients = Array.from({ length: 12 }, (_, i) => ({
      phone: `+62812000000${String(i).padStart(2, "0")}`,
    }));
    const res = await sendBlast(USER, ORG, {
      recipients,
      message: " Promo! ",
    });

    expect(res).toEqual({
      enqueuedIds: recipients.map((_, i) => `outbox-${i + 1}`),
      count: 12,
      ratePerMinute: BLAST_DEFAULT_RATE_PER_MINUTE,
      intervalMs: 3000,
    });
    expect(fake.txCount).toBe(1);
    expect(fake.locks.map((l) => l.params)).toEqual([[`wa:${ORG}`]]);
    expect(fake.outboxInsertSizes).toEqual([12]);
    expect(fake.outbox.every((r) => r.message === "Promo!")).toBe(true);
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "whatsapp.blast.send",
      entity: "whatsapp_outbox",
      entityId: null,
      metadata: {
        count: 12,
        ratePerMinute: BLAST_DEFAULT_RATE_PER_MINUTE,
        intervalMs: 3000,
        phones: recipients
          .slice(0, BLAST_AUDIT_PHONE_SAMPLE)
          .map((r) => maskPhone(r.phone)),
      },
    });
  });

  it("sesi belum connected: melempar dan tidak menulis outbox atau audit", async () => {
    fake.sessionStatus = "disconnected";
    await expect(
      sendBlast(USER, ORG, {
        recipients: [{ phone: "+6281" }, { phone: "+6282" }],
        message: "Promo!",
      }),
    ).rejects.toThrow("belum tersambung");
    expect(fake.txCount).toBe(1);
    expect(fake.outbox).toHaveLength(0);
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("menolak: pesan kosong, penerima kosong, over-cap, laju invalid sebelum transaksi", async () => {
    await expect(
      sendBlast(USER, ORG, { recipients: [{ phone: "x" }], message: "  " }),
    ).rejects.toThrow("wajib diisi");
    await expect(
      sendBlast(USER, ORG, { recipients: [], message: "hi" }),
    ).rejects.toThrow("kosong");
    await expect(
      sendBlast(USER, ORG, {
        recipients: Array.from({ length: BLAST_MAX_RECIPIENTS + 1 }, () => ({
          phone: "x",
        })),
        message: "hi",
      }),
    ).rejects.toThrow("Maksimal");
    await expect(
      sendBlast(USER, ORG, {
        recipients: [{ phone: "x" }],
        message: "hi",
        ratePerMinute: 0,
      }),
    ).rejects.toThrow("> 0");
    expect(fake.txCount).toBe(0);
    expect(fake.outbox).toHaveLength(0);
  });
});
