import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrgScopeError } from "@/lib/org-scope";

type Query = { sql: string; params: unknown[]; via: "db" | "tx" };

const fake = vi.hoisted(() => ({
  queries: [] as Query[],
  rows: [] as unknown[][],
  txToken: null as unknown,
  requireOrgRole: vi.fn(),
  getEmployeeByUser: vi.fn(),
  recordAudit: vi.fn(),
  sendWaNotify: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const schema = await import("@/db/schema");
  const attach = (
    instance: ReturnType<typeof drizzle.mock>,
    via: "db" | "tx",
  ) => {
    type Prepared = ReturnType<typeof instance._.session.prepareQuery>;
    instance._.session.prepareQuery = ((query: {
      sql: string;
      params: unknown[];
    }) => {
      fake.queries.push({ sql: query.sql, params: query.params, via });
      const prepared = {
        execute: async () => fake.rows.shift() ?? [],
        setToken: () => prepared,
      };
      return prepared as unknown as Prepared;
    }) as typeof instance._.session.prepareQuery;
    return instance;
  };
  const db = attach(drizzle.mock({ schema }), "db");
  const tx = attach(drizzle.mock({ schema }), "tx");
  fake.txToken = tx;
  db.transaction = (async (fn: (t: typeof tx) => Promise<unknown>) =>
    fn(tx)) as unknown as typeof db.transaction;
  return { db };
});

vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: fake.requireOrgRole,
}));

vi.mock("@/lib/repos/hrm-repo", () => ({
  getEmployeeByUser: fake.getEmployeeByUser,
}));

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: fake.recordAudit,
}));

vi.mock("@/lib/whatsapp/hr-notify", () => ({
  sendWaNotify: fake.sendWaNotify,
}));

import * as attendanceService from "./service";
import { AttendanceError, checkIn, checkOut } from "./service";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const EMP_ID = "33333333-3333-4333-8333-333333333333";
const SHIFT = {
  id: "shift-1",
  orgId: ORG,
  name: "Office",
  startTime: "09:00",
  endTime: "17:00",
};
const EMPLOYEE = {
  id: EMP_ID,
  orgId: ORG,
  branchId: "branch-1",
  userId: USER,
  name: "Budi",
};

// 2026-10-19 02:00 UTC = 09:00 WIB (on time)
const NINE_WIB = new Date("2026-10-19T02:00:00.000Z");
// 2026-10-19 02:30 UTC = 09:30 WIB (late)
const LATE_WIB = new Date("2026-10-19T02:30:00.000Z");
// 2026-10-19 11:30 UTC = 18:30 WIB (30m past 1h threshold => 30m overtime)
const OUT_WIB = new Date("2026-10-19T11:30:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockResolvedValue({ role: "member" });
  fake.getEmployeeByUser.mockResolvedValue(EMPLOYEE);
  fake.recordAudit.mockResolvedValue({ id: "audit-1" });
  fake.sendWaNotify.mockResolvedValue(undefined);
});

describe("attendance service — checkIn", () => {
  it("enforces member role before any DB or employee lookup", async () => {
    fake.requireOrgRole.mockRejectedValue(
      new OrgScopeError("NO_MEMBERSHIP", "Anda bukan anggota organisasi ini."),
    );

    await expect(
      checkIn({ orgId: ORG, userId: USER, now: NINE_WIB, gps: null, ssid: null }),
    ).rejects.toThrow(OrgScopeError);

    expect(fake.requireOrgRole).toHaveBeenCalledWith(USER, ORG, "member");
    expect(fake.getEmployeeByUser).not.toHaveBeenCalled();
    expect(fake.queries).toHaveLength(0);
  });

  it("throws NO_EMPLOYEE when user has no employee record in org", async () => {
    fake.getEmployeeByUser.mockResolvedValue(null);

    await expect(
      checkIn({ orgId: ORG, userId: USER, now: NINE_WIB, gps: null, ssid: null }),
    ).rejects.toMatchObject({ name: "AttendanceError", code: "NO_EMPLOYEE" });
    expect(fake.getEmployeeByUser).toHaveBeenCalledWith(ORG, USER);
  });

  it("throws NO_SHIFT when org has no shift configured", async () => {
    fake.rows.push([], []); // no shift, no wifi

    await expect(
      checkIn({ orgId: ORG, userId: USER, now: NINE_WIB, gps: null, ssid: null }),
    ).rejects.toMatchObject({ name: "AttendanceError", code: "NO_SHIFT" });
  });

  it("rejects duplicate check-in using a single attendance SELECT", async () => {
    fake.rows.push(
      [SHIFT],
      [{ ssid: "OFFICE" }],
      [{ id: "att-1", checkInAt: NINE_WIB, status: "ontime" }],
    );

    await expect(
      checkIn({
        orgId: ORG,
        userId: USER,
        now: NINE_WIB,
        gps: null,
        ssid: "OFFICE",
      }),
    ).rejects.toMatchObject({
      name: "AttendanceError",
      code: "ALREADY_CHECKED_IN",
    });

    const attReads = fake.queries.filter((q) =>
      q.sql.includes('from "attendances"'),
    );
    expect(attReads).toHaveLength(1);
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });

  it("inserts Wi-Fi check-in and records audit inside one transaction", async () => {
    fake.rows.push(
      [SHIFT],
      [{ ssid: "OFFICE-WIFI" }],
      [], // no existing attendance today
      [{ id: "att-new" }], // insert returning
    );

    const res = await checkIn({
      orgId: ORG,
      userId: USER,
      now: NINE_WIB,
      gps: null,
      ssid: "office-wifi",
    });

    expect(res).toEqual({
      attendanceId: "att-new",
      result: { ok: true, status: "ontime", method: "wifi" },
    });
    const txQueries = fake.queries.filter((q) => q.via === "tx");
    expect(txQueries.map((q) => q.sql)).toEqual([
      expect.stringContaining('from "attendances"'),
      expect.stringContaining('insert into "attendances"'),
    ]);
    expect(fake.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        userId: USER,
        action: "attendance.check_in",
        entity: "attendance",
        entityId: "att-new",
        metadata: { method: "wifi", status: "ontime" },
      }),
      fake.txToken,
    );
    expect(fake.sendWaNotify).not.toHaveBeenCalled();
  });

  it("updates pre-marked WFH row in a single attendance SELECT and supports explicit wfh + default now", async () => {
    fake.rows.push(
      [SHIFT],
      [],
      [{ id: "att-wfh", checkInAt: null, status: "wfh" }],
      [{ id: "att-wfh" }],
    );

    const res = await checkIn({
      orgId: ORG,
      userId: USER,
      now: LATE_WIB,
      gps: null,
      ssid: null,
    });

    expect(res).toEqual({
      attendanceId: "att-wfh",
      result: { ok: true, status: "wfh", method: "manual" },
    });
    const attReads = fake.queries.filter((q) =>
      q.sql.includes('from "attendances"'),
    );
    expect(attReads).toHaveLength(1);
    expect(
      fake.queries.some(
        (q) => q.via === "tx" && q.sql.includes('update "attendances"'),
      ),
    ).toBe(true);

    // Explicit wfh=true with omitted optional fields (now/gps/ssid)
    fake.queries.length = 0;
    fake.rows.push([SHIFT], [], [], [{ id: "att-explicit-wfh" }]);
    const explicit = await checkIn({ orgId: ORG, userId: USER, wfh: true });
    expect(explicit).toEqual({
      attendanceId: "att-explicit-wfh",
      result: { ok: true, status: "wfh", method: "manual" },
    });
  });

  it("throws NOT_ALLOWED when check-in rules reject location/wifi", async () => {
    fake.rows.push([SHIFT], [{ ssid: "OFFICE" }], []);

    await expect(
      checkIn({
        orgId: ORG,
        userId: USER,
        now: NINE_WIB,
        gps: null,
        ssid: "WARUNG",
      }),
    ).rejects.toThrow(AttendanceError);
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });

  it("sends best-effort late WA notification without failing check-in when WA errors", async () => {
    fake.rows.push([SHIFT], [{ ssid: "OFFICE" }], [], [{ id: "att-late" }]);
    fake.sendWaNotify.mockRejectedValue(new Error("WA down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await checkIn({
      orgId: ORG,
      userId: USER,
      now: LATE_WIB,
      gps: null,
      ssid: "OFFICE",
    });

    expect(res.result).toEqual({ ok: true, status: "late", method: "wifi" });
    expect(fake.sendWaNotify).toHaveBeenCalledWith(USER, ORG, {
      kind: "attendance_late",
      employeeId: EMP_ID,
      date: "2026-10-19",
      checkInAt: LATE_WIB,
    });
    warn.mockRestore();
  });
});

describe("attendance service — checkOut", () => {
  it("enforces member role and rejects checkout without open check-in", async () => {
    fake.rows.push([SHIFT], []);

    await expect(
      checkOut({ orgId: ORG, userId: USER, now: OUT_WIB }),
    ).rejects.toMatchObject({
      name: "AttendanceError",
      code: "NO_OPEN_ATTENDANCE",
    });
    expect(fake.requireOrgRole).toHaveBeenCalledWith(USER, ORG, "member");
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });

  it("updates overtime and records audit in one transaction", async () => {
    fake.rows.push(
      [SHIFT],
      [{ id: "att-1", checkInAt: NINE_WIB }],
      [], // update
    );

    const res = await checkOut({ orgId: ORG, userId: USER, now: OUT_WIB });

    expect(res).toEqual({ attendanceId: "att-1", overtimeMinutes: 30 });
    expect(
      fake.queries.some(
        (q) => q.via === "tx" && q.sql.includes('update "attendances"'),
      ),
    ).toBe(true);
    expect(fake.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        userId: USER,
        action: "attendance.check_out",
        entity: "attendance",
        entityId: "att-1",
        metadata: { overtimeMinutes: 30 },
      }),
      fake.txToken,
    );
  });
});

describe("attendance service — listAttendances & countPresentToday", () => {
  it("validates date range and scopes listAttendances query to orgId", async () => {
    await expect(
      attendanceService.listAttendances(ORG, {
        from: "2026-10-20",
        to: "2026-10-19",
      }),
    ).rejects.toThrow(/tidak valid/);

    await expect(
      attendanceService.listAttendances(ORG, {
        from: "2026-01-01",
        to: "2026-03-10",
      }),
    ).rejects.toThrow(/maksimal 62/);

    fake.rows.push([{ id: "att-1" }]);
    const list = await attendanceService.listAttendances(ORG, {
      from: "2026-10-01",
      to: "2026-10-31",
      employeeId: EMP_ID,
    });
    expect(list).toEqual([{ id: "att-1" }]);
    expect(fake.queries[0].params).toContain(ORG);
    expect(fake.queries[0].params).toContain(EMP_ID);
  });

  it("countPresentToday counts ontime, late, and wfh rows for the org date", async () => {
    fake.rows.push([{ n: 12 }]);
    await expect(
      attendanceService.countPresentToday(ORG, "2026-10-19"),
    ).resolves.toBe(12);
    expect(fake.queries[0].params).toEqual([
      ORG,
      "2026-10-19",
      "ontime",
      "late",
      "wfh",
    ]);
  });
});
