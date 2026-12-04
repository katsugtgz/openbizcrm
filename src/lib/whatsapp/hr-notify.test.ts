import { describe, it, expect, vi, beforeEach } from "vitest";

// Fake @/db: select().from(table).where() mengembalikan baris yang diisi
// test per tabel (kunci = objek tabel drizzle), lewat .limit() maupun await
// langsung. Tanpa insert/update/transaction, jadi setiap percobaan menulis
// lewat jalur ini melempar. fake.selects menghitung jumlah query.
const fake = vi.hoisted(() => ({
  rows: new Map<unknown, unknown>(),
  selects: vi.fn(),
}));

vi.mock("@/db", () => ({
  db: {
    select: () => {
      fake.selects();
      return {
        from: (table: unknown) => ({
          where: () => {
            const rows = (fake.rows.get(table) ?? []) as unknown[];
            return {
              limit: async () => rows,
              then: (done: (value: unknown[]) => unknown) => done(rows),
            };
          },
        }),
      };
    },
  },
}));

vi.mock("./service", () => ({
  enqueueWhatsappMessage: vi.fn(
    async (
      _u: string,
      _o: string,
      input: { phone: string; message: string },
    ) => ({
      id: `row-${input.phone}`,
      orgId: _o,
      phone: input.phone,
      message: input.message,
      status: "queued",
      attempts: 0,
      lastError: null,
      sentAt: null,
      claimedAt: null,
      createdAt: new Date(),
    }),
  ),
  maskPhone: vi.fn((p: string) => `masked(${p})`),
}));

import { employees, organizations, whatsappSessions } from "@/db/schema";
import { enqueueWhatsappMessage } from "./service";
import {
  shouldSendWaNotify,
  sendWaNotify,
  sendWaNotifyBatch,
  type HrNotifyEvent,
  type WaNotifySkipReason,
} from "./hr-notify";

beforeEach(() => {
  vi.clearAllMocks();
  fake.rows.clear();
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

// ---------------- sendWaNotify / sendWaNotifyBatch ----------------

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
  /** null = baris org tidak ada. */
  org?: { name: string; waNotifyEnabled: boolean } | null;
  /** null = sesi belum pernah dibuat. */
  session?: { status: string } | null;
  /** null / kosong = karyawan tidak ditemukan di org ini. */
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

const SENDABLE: Array<{
  event: HrNotifyEvent;
  message: string;
  dedupeKey: string;
}> = [
  {
    event: {
      kind: "attendance_late",
      employeeId: "e-sinta",
      date: "2026-10-19",
      checkInAt: new Date("2026-10-19T02:16:00.000Z"),
    },
    message:
      "*PT Maju*\nHalo Sinta, presensi masuk Anda tanggal 2026-10-19 tercatat terlambat.",
    dedupeKey: "late:2026-10-19:e-sinta",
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
    dedupeKey: "payslip:2026-1:e-sinta",
  },
  {
    event: {
      kind: "penalty_issued",
      penaltyId: "pen-1",
      employeeId: "e-sinta",
      severity: "sedang",
      points: 10,
      reason: "Terlambat 3x",
    },
    message:
      "*PT Maju*\nHalo Sinta, ada catatan pelanggaran baru untuk Anda.\nTingkat: Sedang\nPoin: 10\nAlasan: Terlambat 3x",
    dedupeKey: "penalty:pen-1",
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

const ENQUEUED = { enqueued: true, outboxId: "row-6281234567890" };

describe("sendWaNotify (mocked service)", () => {
  it.each(SENDABLE)(
    "$event.kind: karyawan eligible -> satu baris outbox",
    async ({ event, message, dedupeKey }) => {
      seed();
      await expect(sendWaNotify("u", "o", event)).resolves.toEqual(ENQUEUED);
      expect(vi.mocked(enqueueWhatsappMessage).mock.calls).toEqual([
        ["u", "o", { phone: "6281234567890", message, dedupeKey }],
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
      await expect(sendWaNotify("u", "o", event)).resolves.toEqual({
        enqueued: false,
        reason,
      });
      expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
    },
  );

  it("tanpa nama perusahaan: pesan tetap terkirim tanpa header", async () => {
    seed({ org: { name: "", waNotifyEnabled: true } });
    await sendWaNotify("u", "o", SENDABLE[0]!.event);
    expect(vi.mocked(enqueueWhatsappMessage).mock.calls[0]?.[2]).toEqual({
      phone: "6281234567890",
      message:
        "Halo Sinta, presensi masuk Anda tanggal 2026-10-19 tercatat terlambat.",
      dedupeKey: "late:2026-10-19:e-sinta",
    });
  });

  it("penalty_issued memakai penaltyId untuk dedupeKey bila disediakan", async () => {
    seed();
    await sendWaNotify("u", "o", {
      kind: "penalty_issued",
      employeeId: "e-sinta",
      severity: "ringan",
      points: 5,
      reason: "Telat",
      penaltyId: "pen-123",
    });
    expect(vi.mocked(enqueueWhatsappMessage).mock.calls[0]?.[2]).toMatchObject({
      dedupeKey: "penalty:pen-123",
    });
  });
});

describe("sendWaNotifyBatch (mocked service)", () => {
  it("semua eligible -> satu baris outbox per event, urutan pertahankan", async () => {
    seed();
    const events = SENDABLE.map(({ event }) => event);
    await expect(sendWaNotifyBatch("u", "o", events)).resolves.toEqual([
      ENQUEUED,
      ENQUEUED,
      ENQUEUED,
    ]);
    expect(
      vi.mocked(enqueueWhatsappMessage).mock.calls.map((c) => c[2].message),
    ).toEqual(SENDABLE.map(({ message }) => message));
  });

  it("batch campuran: tiap hasil mengikuti karyawannya sendiri, satu query karyawan", async () => {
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
      // ID karyawan org lain: tidak ditemukan di org ini.
      {
        kind: "payroll_posted",
        employeeId: "e-org-lain",
        year: 2026,
        month: 1,
      },
    ];
    await expect(sendWaNotifyBatch("u", "o", events)).resolves.toEqual([
      ENQUEUED,
      { enqueued: false, reason: "employee_opt_out" },
      { enqueued: false, reason: "missing_phone" },
      { enqueued: false, reason: "missing_phone" },
    ]);
    expect(enqueueWhatsappMessage).toHaveBeenCalledTimes(1);
    // Org + sesi + seluruh karyawan: 3 query, bukan 2 + jumlah event.
    expect(fake.selects).toHaveBeenCalledTimes(3);
  });

  it.each(SKIPS)(
    "%s: seluruh batch dilewati tanpa outbox, tanpa error",
    async (reason, opts) => {
      seed(opts);
      const events = SENDABLE.map(({ event }) => event);
      await expect(sendWaNotifyBatch("u", "o", events)).resolves.toEqual(
        events.map(() => ({ enqueued: false, reason })),
      );
      expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
    },
  );

  it("batch kosong -> hasil kosong tanpa enqueue", async () => {
    seed();
    await expect(sendWaNotifyBatch("u", "o", [])).resolves.toEqual([]);
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });
});
