import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

type Row = Record<string, unknown>;

const fake = vi.hoisted(() => {
  const rows = new Map<unknown, Row[]>();
  const reads = vi.fn();
  const locks: Array<{ sql: string; params: unknown[] }> = [];
  const outbox: Row[] = [];
  const outboxInsertSizes: number[] = [];
  let txCount = 0;
  let seq = 0;
  let onLock: (() => void) | null = null;

  const selectFrom = (table: unknown, countRead: boolean) => {
    if (countRead) reads(table);
    return {
      from: (t: unknown) => {
        if (countRead && reads.mock.calls.at(-1)?.[0] === undefined) {
          reads.mock.calls[reads.mock.calls.length - 1] = [t];
        }
        return {
          where: () => {
            const list = [...(rows.get(t) ?? [])];
            return {
              limit: () => ({
                for: async () => list,
                then: (
                  done: (value: Row[]) => unknown,
                  fail?: (err: unknown) => unknown,
                ) => Promise.resolve(list).then(done, fail),
              }),
              then: (
                done: (value: Row[]) => unknown,
                fail?: (err: unknown) => unknown,
              ) => Promise.resolve(list).then(done, fail),
            };
          },
        };
      },
    };
  };

  return {
    rows,
    reads,
    locks,
    outbox,
    outboxInsertSizes,
    get txCount() {
      return txCount;
    },
    set onLock(fn: (() => void) | null) {
      onLock = fn;
    },
    reset() {
      rows.clear();
      locks.length = 0;
      outbox.length = 0;
      outboxInsertSizes.length = 0;
      txCount = 0;
      seq = 0;
      onLock = null;
    },
    db: {
      select: () => selectFrom(undefined, true),
      transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        txCount += 1;
        const snapshotLen = outbox.length;
        const tx = {
          execute: async (query: SQL) => {
            locks.push(new PgDialect().sqlToQuery(query));
            onLock?.();
          },
          select: () => selectFrom(undefined, false),
          insert: (table: unknown) => ({
            values: (values: Row | Row[]) => {
              const list = Array.isArray(values) ? values : [values];
              if (table === whatsappSessions) {
                return {
                  onConflictDoNothing: () => ({
                    returning: async () => {
                      const created: Row = {
                        id: "session-lazy",
                        status: "disconnected",
                        ...list[0],
                      };
                      rows.set(whatsappSessions, [created]);
                      return [created];
                    },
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

import {
  employees,
  organizations,
  whatsappOutbox,
  whatsappSessions,
} from "@/db/schema";
import { requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import * as notifyShim from "./notify";
import * as waService from "./service";
import {
  formatHrNotifyMessage,
  shouldSendWaNotify,
  sendWaNotify,
  sendWaNotifyBatch,
  type HrNotifyEvent,
  type WaNotifySkipReason,
} from "./hr-notify";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  fake.reset();
});

describe("notify.ts Wave 1 compatibility shim", () => {
  it("re-exports canonical isValidPhone and normalizePhone from service", () => {
    expect(notifyShim.isValidPhone).toBe(waService.isValidPhone);
    expect(notifyShim.normalizePhone).toBe(waService.normalizePhone);
  });
});

describe("formatHrNotifyMessage (pure)", () => {
  it("formats attendance_late, payroll_posted, and penalty_issued with optional company header", () => {
    expect(
      formatHrNotifyMessage(
        {
          kind: "attendance_late",
          employeeId: "e-1",
          date: " 2026-10-19 ",
          checkInAt: new Date("2026-10-19T02:16:00.000Z"),
        },
        " Sinta ",
        " PT Maju ",
      ),
    ).toBe(
      "*PT Maju*\nHalo Sinta, presensi masuk Anda tanggal 2026-10-19 tercatat terlambat.",
    );

    expect(
      formatHrNotifyMessage(
        { kind: "payroll_posted", employeeId: "e-1", year: 2026, month: 1 },
        "Budi",
      ),
    ).toBe(
      "Halo Budi, slip gaji periode Januari 2026 sudah tersedia. Silakan cek aplikasi untuk detailnya.",
    );

    expect(
      formatHrNotifyMessage(
        {
          kind: "penalty_issued",
          employeeId: "e-1",
          severity: "sedang",
          points: 10,
          reason: " Terlambat 3x ",
        },
        "Rudi",
        "PT Maju",
      ),
    ).toBe(
      "*PT Maju*\nHalo Rudi, ada catatan pelanggaran baru untuk Anda.\nTingkat: Sedang\nPoin: 10\nAlasan: Terlambat 3x",
    );
  });

  it("rejects blank employee name, date, or penalty reason", () => {
    expect(() =>
      formatHrNotifyMessage(
        {
          kind: "attendance_late",
          employeeId: "e-1",
          date: " ",
          checkInAt: new Date(),
        },
        "Sinta",
      ),
    ).toThrow("wajib diisi");
    expect(() =>
      formatHrNotifyMessage(
        { kind: "payroll_posted", employeeId: "e-1", year: 2026, month: 1 },
        " ",
      ),
    ).toThrow("wajib diisi");
    expect(() =>
      formatHrNotifyMessage(
        {
          kind: "penalty_issued",
          employeeId: "e-1",
          severity: "ringan",
          points: 5,
          reason: " ",
        },
        "Rudi",
      ),
    ).toThrow("wajib diisi");
  });
});

describe("shouldSendWaNotify (pure)", () => {
  const ELIGIBLE = {
    orgEnabled: true,
    employeeOptIn: true,
    phone: "0812-3456 789",
    sessionConnected: true,
  };

  it("lolos semua syarat -> kirim dengan nomor dinormalisasi", () => {
    expect(shouldSendWaNotify(ELIGIBLE)).toEqual({
      send: true,
      phone: "628123456789",
    });
  });

  it.each([
    ["org_disabled", { orgEnabled: false }],
    ["employee_opt_out", { employeeOptIn: false }],
    ["session_disconnected", { sessionConnected: false }],
  ] as const)("%s", (reason, override) => {
    expect(shouldSendWaNotify({ ...ELIGIBLE, ...override })).toEqual({
      send: false,
      reason,
    });
  });

  it("missing_phone: null / kosong / spasi", () => {
    for (const phone of [null, "", "   "]) {
      expect(shouldSendWaNotify({ ...ELIGIBLE, phone })).toEqual({
        send: false,
        reason: "missing_phone",
      });
    }
  });

  it("invalid_phone: digit kurang dari 7", () => {
    expect(shouldSendWaNotify({ ...ELIGIBLE, phone: "12345" })).toEqual({
      send: false,
      reason: "invalid_phone",
    });
  });

  it("bila beberapa syarat gagal sekaligus, alasan pertama yang menang", () => {
    const none = { employeeOptIn: false, phone: null, sessionConnected: false };
    expect(shouldSendWaNotify({ ...none, orgEnabled: false })).toEqual({
      send: false,
      reason: "org_disabled",
    });
    expect(shouldSendWaNotify({ ...none, orgEnabled: true })).toEqual({
      send: false,
      reason: "employee_opt_out",
    });
    expect(
      shouldSendWaNotify({ ...none, orgEnabled: true, employeeOptIn: true }),
    ).toEqual({ send: false, reason: "missing_phone" });
    expect(
      shouldSendWaNotify({
        ...none,
        orgEnabled: true,
        employeeOptIn: true,
        phone: "12345",
      }),
    ).toEqual({ send: false, reason: "invalid_phone" });
    expect(
      shouldSendWaNotify({
        ...none,
        orgEnabled: true,
        employeeOptIn: true,
        phone: "0812345678",
      }),
    ).toEqual({ send: false, reason: "session_disconnected" });
  });
});

// ---------------- sendWaNotify / sendWaNotifyBatch (real service) ----------------

type EmployeeRow = {
  id: string;
  name: string;
  phone: string | null;
  waNotifyOptIn: boolean;
};

const SINTA: EmployeeRow = {
  id: "e-sinta",
  name: "Sinta",
  phone: "081234567890",
  waNotifyOptIn: true,
};

interface Seed {
  org?: { name: string; waNotifyEnabled: boolean } | null;
  session?: { status: string } | null;
  staff?: EmployeeRow[] | null;
}

function seed(opts: Seed = {}): void {
  const org =
    opts.org === undefined
      ? { name: "PT Maju", waNotifyEnabled: true }
      : opts.org;
  const session =
    opts.session === undefined ? { status: "connected" } : opts.session;
  const staff = opts.staff === undefined ? [SINTA] : opts.staff;
  fake.rows.set(organizations, org ? [org] : []);
  fake.rows.set(whatsappSessions, session ? [session] : []);
  fake.rows.set(employees, staff === null ? [] : staff);
}

const SENDABLE: Array<{ event: HrNotifyEvent; message: string }> = [
  {
    event: {
      kind: "attendance_late",
      employeeId: "e-sinta",
      date: "2026-10-19",
      checkInAt: new Date("2026-10-19T02:16:00.000Z"),
    },
    message:
      "*PT Maju*\nHalo Sinta, presensi masuk Anda tanggal 2026-10-19 tercatat terlambat.",
  },
  {
    event: {
      kind: "payroll_posted",
      employeeId: "e-sinta",
      year: 2026,
      month: 1,
    },
    message:
      "*PT Maju*\nHalo Sinta, slip gaji periode Januari 2026 sudah tersedia. Silakan cek aplikasi untuk detailnya.",
  },
  {
    event: {
      kind: "penalty_issued",
      employeeId: "e-sinta",
      severity: "sedang",
      points: 10,
      reason: "Terlambat 3x",
    },
    message:
      "*PT Maju*\nHalo Sinta, ada catatan pelanggaran baru untuk Anda.\nTingkat: Sedang\nPoin: 10\nAlasan: Terlambat 3x",
  },
];

const SKIPS: Array<[WaNotifySkipReason, Seed]> = [
  ["org_disabled", { org: { name: "PT Maju", waNotifyEnabled: false } }],
  ["org_disabled", { org: null }],
  ["employee_opt_out", { staff: [{ ...SINTA, waNotifyOptIn: false }] }],
  ["missing_phone", { staff: [{ ...SINTA, phone: null }] }],
  ["missing_phone", { staff: null }],
  ["invalid_phone", { staff: [{ ...SINTA, phone: "bukan-nomor" }] }],
  ["session_disconnected", { session: { status: "qr" } }],
  ["session_disconnected", { session: null }],
];

describe("sendWaNotify (real service enqueue)", () => {
  it.each(SENDABLE)(
    "$event.kind: karyawan eligible -> satu baris outbox",
    async ({ event, message }) => {
      seed();
      await expect(sendWaNotify(USER, ORG, event)).resolves.toEqual({
        enqueued: true,
        outboxId: "outbox-1",
      });
      expect(fake.txCount).toBe(1);
      expect(fake.outbox).toMatchObject([
        { orgId: ORG, phone: "6281234567890", message },
      ]);
    },
  );

  it.each(
    SENDABLE.flatMap(({ event }) =>
      SKIPS.map(([reason, opts]) => ({ event, reason, opts })),
    ),
  )(
    "$event.kind + $reason: tanpa outbox, tanpa error",
    async ({ event, reason, opts }) => {
      seed(opts);
      await expect(sendWaNotify(USER, ORG, event)).resolves.toEqual({
        enqueued: false,
        reason,
      });
      expect(fake.txCount).toBe(0);
      expect(fake.outbox).toHaveLength(0);
    },
  );

  it("tanpa nama perusahaan: pesan tetap terkirim tanpa header", async () => {
    seed({ org: { name: "", waNotifyEnabled: true } });
    await sendWaNotify(USER, ORG, SENDABLE[0]!.event);
    expect(fake.outbox[0]).toMatchObject({
      phone: "6281234567890",
      message:
        "Halo Sinta, presensi masuk Anda tanggal 2026-10-19 tercatat terlambat.",
    });
  });
});

describe("sendWaNotifyBatch (atomic 1-tx enqueueWhatsappBatch)", () => {
  it("semua eligible -> 1 tx, 1 role check, 1 lock, 1 multi-row insert, 1 audit, urutan terjaga", async () => {
    seed();
    const events = SENDABLE.map(({ event }) => event);
    await expect(sendWaNotifyBatch(USER, ORG, events)).resolves.toEqual([
      { enqueued: true, outboxId: "outbox-1" },
      { enqueued: true, outboxId: "outbox-2" },
      { enqueued: true, outboxId: "outbox-3" },
    ]);
    expect(fake.txCount).toBe(1);
    expect(requireOrgRole).toHaveBeenCalledTimes(1);
    expect(fake.locks.map((l) => l.params)).toEqual([[`wa:${ORG}`]]);
    expect(fake.outboxInsertSizes).toEqual([3]);
    expect(fake.outbox.map((r) => r.message)).toEqual(
      SENDABLE.map(({ message }) => message),
    );
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "whatsapp.hr_notify.batch",
      entity: "whatsapp_outbox",
      entityId: null,
      metadata: {
        enqueued: 3,
        skipped: 0,
        kinds: ["attendance_late", "payroll_posted", "penalty_issued"],
      },
    });
  });

  it("batch campuran: hanya item eligible masuk 1 multi-row tx, hasil sejajar events, 3 query baca", async () => {
    seed({
      staff: [
        SINTA,
        { ...SINTA, id: "e-2", waNotifyOptIn: false },
        { ...SINTA, id: "e-3", phone: null },
      ],
    });
    const events: HrNotifyEvent[] = [
      { kind: "payroll_posted", employeeId: "e-sinta", year: 2026, month: 1 },
      { kind: "payroll_posted", employeeId: "e-2", year: 2026, month: 1 },
      { kind: "payroll_posted", employeeId: "e-3", year: 2026, month: 1 },
      {
        kind: "payroll_posted",
        employeeId: "e-org-lain",
        year: 2026,
        month: 1,
      },
    ];
    await expect(sendWaNotifyBatch(USER, ORG, events)).resolves.toEqual([
      { enqueued: true, outboxId: "outbox-1" },
      { enqueued: false, reason: "employee_opt_out" },
      { enqueued: false, reason: "missing_phone" },
      { enqueued: false, reason: "missing_phone" },
    ]);
    expect(fake.reads).toHaveBeenCalledTimes(3);
    expect(fake.txCount).toBe(1);
    expect(fake.outboxInsertSizes).toEqual([1]);
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "whatsapp.hr_notify.batch",
      metadata: { enqueued: 1, skipped: 3, kinds: ["payroll_posted"] },
    });
  });

  it.each(SKIPS)(
    "%s: seluruh batch dilewati tanpa tx, role check, insert, atau audit",
    async (reason, opts) => {
      seed(opts);
      const events = SENDABLE.map(({ event }) => event);
      await expect(sendWaNotifyBatch(USER, ORG, events)).resolves.toEqual(
        events.map(() => ({ enqueued: false, reason })),
      );
      expect(fake.txCount).toBe(0);
      expect(requireOrgRole).not.toHaveBeenCalled();
      expect(fake.outbox).toHaveLength(0);
      expect(recordAudit).not.toHaveBeenCalled();
    },
  );

  it("batch kosong -> hasil kosong tanpa query atau tx", async () => {
    seed();
    await expect(sendWaNotifyBatch(USER, ORG, [])).resolves.toEqual([]);
    expect(fake.reads).not.toHaveBeenCalled();
    expect(fake.txCount).toBe(0);
    expect(fake.outbox).toHaveLength(0);
  });

  it("disconnect race saat tx kunci sesi: melempar dan tidak meninggalkan baris parsial", async () => {
    seed();
    fake.onLock = () => {
      fake.rows.set(whatsappSessions, [{ status: "disconnected" }]);
    };
    const events = SENDABLE.map(({ event }) => event);
    await expect(sendWaNotifyBatch(USER, ORG, events)).rejects.toThrow(
      "belum tersambung",
    );
    expect(fake.txCount).toBe(1);
    expect(fake.outbox).toHaveLength(0);
    expect(recordAudit).not.toHaveBeenCalled();
  });
});
