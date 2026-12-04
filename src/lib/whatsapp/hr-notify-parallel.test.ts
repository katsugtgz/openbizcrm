import { describe, it, expect, vi, beforeEach } from "vitest";

interface Lazy {
  limit(): Lazy;
  then(
    done: (value: unknown) => unknown,
    fail?: (reason: unknown) => unknown,
  ): Promise<unknown>;
}

type Row = Record<string, unknown>;

const fake = vi.hoisted(() => {
  const rows = new Map<unknown, Row[]>();
  const started: unknown[] = [];
  const insertedBatches: Row[][] = [];
  let txCount = 0;
  let seq = 0;
  let gate: Promise<void> = Promise.resolve();

  return {
    rows,
    started,
    insertedBatches,
    get txCount() {
      return txCount;
    },
    get gate() {
      return gate;
    },
    set gate(p: Promise<void>) {
      gate = p;
    },
    reset() {
      rows.clear();
      started.length = 0;
      insertedBatches.length = 0;
      txCount = 0;
      seq = 0;
      gate = Promise.resolve();
    },
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            const list = rows.get(table) ?? [];
            const lazy: Lazy = {
              limit: () => lazy,
              then: (done, fail) => {
                started.push(table);
                return gate.then(() => list).then(done, fail);
              },
            };
            return lazy;
          },
        }),
      }),
      transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        txCount += 1;
        const tx = {
          execute: async () => {},
          select: () => ({
            from: (table: unknown) => ({
              where: () => ({
                limit: () => ({
                  for: async () => rows.get(table) ?? [],
                }),
              }),
            }),
          }),
          insert: () => ({
            values: (values: Row | Row[]) => ({
              returning: async () => {
                const list = Array.isArray(values) ? values : [values];
                const inserted = list.map((item) => ({
                  id: `outbox-${++seq}`,
                  status: "queued",
                  ...item,
                }));
                insertedBatches.push(inserted);
                return inserted;
              },
            }),
          }),
        };
        return run(tx);
      },
    },
  };
});

vi.mock("@/db", () => ({ db: fake.db }));
vi.mock("@/lib/org-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/org-scope")>();
  return {
    ...actual,
    requireOrgRole: vi.fn(async () => ({ role: "member" as const })),
  };
});
vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: vi.fn(async () => ({})),
}));

import { employees, organizations, whatsappSessions } from "@/db/schema";
import {
  sendWaNotify,
  sendWaNotifyBatch,
  type HrNotifyEvent,
} from "./hr-notify";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

const SINTA = {
  id: "e-sinta",
  name: "Sinta",
  phone: "081234567890",
  waNotifyOptIn: true,
};

const BUDI = { ...SINTA, id: "e-budi", name: "Budi", phone: "081234567891" };

const EVENT: HrNotifyEvent = {
  kind: "payroll_posted",
  employeeId: "e-sinta",
  year: 2026,
  month: 1,
};

/** Buka gerbang tiap query; kembalikan fungsi untuk membukanya. */
function closeGate(): () => void {
  let open!: () => void;
  fake.gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return open;
}

/** Biarkan seluruh microtask habis tanpa membuka gerbang. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  fake.reset();
  fake.rows.set(organizations, [{ name: "PT Maju", waNotifyEnabled: true }]);
  fake.rows.set(whatsappSessions, [{ status: "connected" }]);
  fake.rows.set(employees, [SINTA]);
});

describe("baca konteks HR berjalan bersamaan", () => {
  it("sendWaNotify: org, sesi, dan karyawan dimulai sebelum salah satu selesai", async () => {
    const open = closeGate();
    const pending = sendWaNotify(USER, ORG, EVENT);
    await flush();
    expect(fake.started).toHaveLength(3);
    expect(fake.started).toEqual(
      expect.arrayContaining([organizations, whatsappSessions, employees]),
    );
    expect(fake.txCount).toBe(0);

    open();
    await expect(pending).resolves.toEqual({
      enqueued: true,
      outboxId: "outbox-1",
    });
    expect(fake.started).toHaveLength(3);
    expect(fake.txCount).toBe(1);
  });

  it("sendWaNotifyBatch: baca maju bersamaan, lalu 1 transaksi atomik menjaga urutan events", async () => {
    fake.rows.set(employees, [BUDI, SINTA]);
    const events: HrNotifyEvent[] = [
      EVENT,
      { ...EVENT, employeeId: "e-budi" },
      { ...EVENT, employeeId: "e-org-lain" },
    ];
    const open = closeGate();
    const pending = sendWaNotifyBatch(USER, ORG, events);
    await flush();
    expect(fake.started).toHaveLength(3);
    expect(fake.started).toEqual(
      expect.arrayContaining([organizations, whatsappSessions, employees]),
    );
    expect(fake.txCount).toBe(0);

    open();
    await expect(pending).resolves.toEqual([
      { enqueued: true, outboxId: "outbox-1" },
      { enqueued: true, outboxId: "outbox-2" },
      { enqueued: false, reason: "missing_phone" },
    ]);
    expect(fake.txCount).toBe(1);
    expect(fake.insertedBatches).toHaveLength(1);
    expect(fake.insertedBatches[0]?.map((r) => r.phone)).toEqual([
      "6281234567890",
      "6281234567891",
    ]);
  });

  it("sendWaNotifyBatch: event kosong tanpa query dan tanpa tx", async () => {
    await expect(sendWaNotifyBatch(USER, ORG, [])).resolves.toEqual([]);
    expect(fake.started).toHaveLength(0);
    expect(fake.txCount).toBe(0);
  });
});
