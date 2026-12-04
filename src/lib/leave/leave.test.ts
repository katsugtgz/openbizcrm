import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApproval } from "@/lib/approval";
import { NotFoundError, OrgScopeError } from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";

type Query = { sql: string; params: unknown[]; via: "db" | "tx" };

const fake = vi.hoisted(() => ({
  queries: [] as Query[],
  rows: [] as unknown[][],
  txToken: null as unknown,
  requireOrgRole: vi.fn(),
  getEmployee: vi.fn(),
  getEmployeeByUser: vi.fn(),
  recordAudit: vi.fn(),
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
  getEmployee: fake.getEmployee,
  getEmployeeByUser: fake.getEmployeeByUser,
}));

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: fake.recordAudit,
}));

import {
  InsufficientBalanceError,
  MID_YEAR_DATE,
  computeDuration,
  countPendingLeaves,
  decideLeave,
  getEmployeeLeaveBalance,
  inferType,
  listLeaveRequests,
  submitLeave,
} from "./service";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const APPROVER = "33333333-3333-4333-8333-333333333333";
const EMP_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_USER = "55555555-5555-4555-8555-555555555555";
const APPROVAL_ID = "66666666-6666-4666-8666-666666666666";

beforeEach(() => {
  vi.clearAllMocks();
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockResolvedValue({ role: "member" });
  fake.getEmployee.mockResolvedValue({
    id: EMP_ID,
    orgId: ORG,
    userId: USER,
    name: "Budi",
  });
  fake.getEmployeeByUser.mockResolvedValue({
    id: EMP_ID,
    orgId: ORG,
    userId: USER,
    name: "Budi",
  });
  fake.recordAudit.mockResolvedValue({ id: "audit-1" });
});

describe("leave type inference", () => {
  it("infers izin from explicit flag", () => {
    expect(inferType({ isPermission: true })).toBe("izin");
    expect(inferType({ isPermission: false })).toBe("cuti");
  });

  it("mid-year boundary: Jul-Nov is cuti; Jan-Jun and Dec default to izin", () => {
    expect(inferType({ date: "2026-07-01" })).toBe("cuti");
    expect(inferType({ date: "2026-06-30" })).toBe("izin");
    expect(inferType({ date: "2026-09-15" })).toBe("cuti");
    expect(inferType({ date: "2026-11-30" })).toBe("cuti");
    expect(inferType({ date: "2025-12-31" })).toBe("izin");
    expect(inferType({ date: "2026-01-05" })).toBe("izin");
  });

  it("izin on/after July 1 when forced is allowed; explicit beats date", () => {
    expect(inferType({ isPermission: true, date: "2026-08-01" })).toBe("izin");
    expect(inferType({ isPermission: false, date: "2026-01-01" })).toBe("cuti");
  });
});

describe("duration & MID_YEAR_DATE", () => {
  it("counts inclusive calendar days and returns 0 when reversed", () => {
    expect(computeDuration("2026-08-01", "2026-08-01")).toBe(1);
    expect(computeDuration("2026-08-01", "2026-08-05")).toBe(5);
    expect(computeDuration("2026-08-05", "2026-08-01")).toBe(0);
  });

  it("MID_YEAR_DATE is July 1", () => {
    expect(MID_YEAR_DATE.month).toBe(6);
    expect(MID_YEAR_DATE.date).toBe(1);
  });
});

describe("submitLeave", () => {
  it("rejects missing or invalid date ranges before opening transaction", async () => {
    await expect(
      submitLeave(USER, ORG, { startDate: "", endDate: "2026-08-03" }),
    ).rejects.toThrow(ValidationError);

    await expect(
      submitLeave(USER, ORG, {
        startDate: "2026-08-05",
        endDate: "2026-08-01",
      }),
    ).rejects.toThrow(ValidationError);

    expect(fake.queries).toHaveLength(0);
  });

  it("rejects unlinked employee profile and missing org approver", async () => {
    fake.getEmployeeByUser.mockResolvedValueOnce(null);
    await expect(
      submitLeave(USER, ORG, {
        startDate: "2026-08-01",
        endDate: "2026-08-03",
      }),
    ).rejects.toThrow(/Profil karyawan/);

    fake.rows.push([]); // no admin/owner other than requester
    await expect(
      submitLeave(USER, ORG, {
        startDate: "2026-08-01",
        endDate: "2026-08-03",
      }),
    ).rejects.toThrow(/approver/i);
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });

  it("forbids non-admin member submitting leave for another employee", async () => {
    fake.getEmployee.mockResolvedValueOnce({
      id: EMP_ID,
      orgId: ORG,
      userId: OTHER_USER,
      name: "Orang Lain",
    });

    await expect(
      submitLeave(USER, ORG, {
        employeeId: EMP_ID,
        startDate: "2026-08-01",
        endDate: "2026-08-02",
      }),
    ).rejects.toThrow(OrgScopeError);
  });

  it("persists approval, leave row, and audit inside one transaction", async () => {
    fake.rows.push(
      [{ id: APPROVER, name: "Manager", role: "admin" }],
      [{ id: APPROVAL_ID }],
      [
        {
          id: "leave-1",
          orgId: ORG,
          employeeId: EMP_ID,
          type: "cuti",
          startDate: "2026-08-01",
          endDate: "2026-08-03",
          approvalId: APPROVAL_ID,
        },
      ],
    );

    const res = await submitLeave(USER, ORG, {
      startDate: "2026-08-01",
      endDate: "2026-08-03",
      reason: "Liburan keluarga",
    });

    expect(res.approvalId).toBe(APPROVAL_ID);
    expect(res.requestId).toMatch(/^LV-/);
    expect(res.request.type).toBe("cuti");
    expect(fake.requireOrgRole).toHaveBeenCalledWith(
      USER,
      ORG,
      "member",
      fake.txToken,
    );
    expect(fake.queries.every((q) => q.via === "tx")).toBe(true);
    expect(fake.queries.map((q) => q.sql)).toEqual([
      expect.stringContaining('from "org_memberships"'),
      expect.stringContaining('insert into "approval_requests"'),
      expect.stringContaining('insert into "leave_requests"'),
    ]);
    expect(fake.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        userId: USER,
        action: "leave.submit",
        entity: "leave_request",
        entityId: res.requestId,
        metadata: {
          type: "cuti",
          startDate: "2026-08-01",
          endDate: "2026-08-03",
          days: 3,
        },
      }),
      fake.txToken,
    );
  });
});

describe("decideLeave", () => {
  const pendingApproval = () =>
    createApproval({
      requestId: "LV-REQ-1",
      requestedBy: USER,
      chain: [{ approverId: APPROVER, label: "Atasan" }],
    });

  it("rejects malformed approvalId or unknown decision", async () => {
    await expect(
      decideLeave(APPROVER, ORG, {
        approvalId: "bad-id",
        decision: "approve",
      }),
    ).rejects.toThrow(ValidationError);

    await expect(
      decideLeave(APPROVER, ORG, {
        approvalId: APPROVAL_ID,
        decision: "cancel" as "approve",
      }),
    ).rejects.toThrow(ValidationError);
  });

  it("locks approval FOR UPDATE, transitions, debits cutiRemaining, and records audit in one tx", async () => {
    fake.rows.push(
      [{ id: APPROVAL_ID, state: pendingApproval() }],
      [
        {
          employeeId: EMP_ID,
          type: "cuti",
          startDate: "2026-08-01",
          endDate: "2026-08-03",
        },
      ],
      [{ id: APPROVAL_ID }],
      [
        {
          id: "bal-1",
          orgId: ORG,
          employeeId: EMP_ID,
          year: 2026,
          cutiRemaining: 12,
          izinRemaining: 12,
        },
      ],
      [{ id: "bal-1", cutiRemaining: 9, izinRemaining: 12 }],
    );

    const res = await decideLeave(APPROVER, ORG, {
      approvalId: APPROVAL_ID,
      decision: "approve",
      note: "Disetujui",
    });

    expect(res).toEqual({ status: "approved", requestId: "LV-REQ-1" });
    expect(fake.queries[0].sql).toMatch(/for update/i);
    expect(fake.queries.every((q) => q.via === "tx")).toBe(true);
    expect(
      fake.queries.some((q) => q.sql.includes('update "leave_balances"')),
    ).toBe(true);
    expect(fake.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        userId: APPROVER,
        action: "leave.approve",
        entity: "leave_request",
        entityId: "LV-REQ-1",
        metadata: { note: "Disetujui" },
      }),
      fake.txToken,
    );
  });

  it("does NOT debit leave balance on reject or for sakit/wfh approvals", async () => {
    fake.rows.push(
      [{ id: APPROVAL_ID, state: pendingApproval() }],
      [
        {
          employeeId: EMP_ID,
          type: "cuti",
          startDate: "2026-08-01",
          endDate: "2026-08-03",
        },
      ],
      [{ id: APPROVAL_ID }],
    );
    const rejected = await decideLeave(APPROVER, ORG, {
      approvalId: APPROVAL_ID,
      decision: "reject",
    });
    expect(rejected.status).toBe("rejected");
    expect(
      fake.queries.some((q) => q.sql.includes('"leave_balances"')),
    ).toBe(false);

    fake.queries.length = 0;
    fake.rows.push(
      [{ id: APPROVAL_ID, state: pendingApproval() }],
      [
        {
          employeeId: EMP_ID,
          type: "sakit",
          startDate: "2026-08-01",
          endDate: "2026-08-02",
        },
      ],
      [{ id: APPROVAL_ID }],
    );
    const sakit = await decideLeave(APPROVER, ORG, {
      approvalId: APPROVAL_ID,
      decision: "approve",
    });
    expect(sakit.status).toBe("approved");
    expect(
      fake.queries.some((q) => q.sql.includes('"leave_balances"')),
    ).toBe(false);
  });

  it("throws InsufficientBalanceError (subclass of ValidationError) on overdraft", async () => {
    fake.rows.push(
      [{ id: APPROVAL_ID, state: pendingApproval() }],
      [
        {
          employeeId: EMP_ID,
          type: "izin",
          startDate: "2026-03-01",
          endDate: "2026-03-05",
        },
      ],
      [{ id: APPROVAL_ID }],
      [
        {
          id: "bal-1",
          orgId: ORG,
          employeeId: EMP_ID,
          year: 2026,
          cutiRemaining: 12,
          izinRemaining: 2,
        },
      ],
      [], // conditional update >= 5 failed
      [
        {
          id: "bal-1",
          orgId: ORG,
          employeeId: EMP_ID,
          year: 2026,
          cutiRemaining: 12,
          izinRemaining: 2,
        },
      ],
    );

    const err = await decideLeave(APPROVER, ORG, {
      approvalId: APPROVAL_ID,
      decision: "approve",
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(InsufficientBalanceError);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toContain("Sisa izin tidak cukup");
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });

  it("throws real NotFoundError when leave row or balance row is missing", async () => {
    fake.rows.push([{ id: APPROVAL_ID, state: pendingApproval() }], []);

    await expect(
      decideLeave(APPROVER, ORG, {
        approvalId: APPROVAL_ID,
        decision: "approve",
      }),
    ).rejects.toThrow(NotFoundError);

    fake.rows.push(
      [{ id: APPROVAL_ID, state: pendingApproval() }],
      [
        {
          employeeId: EMP_ID,
          type: "cuti",
          startDate: "2026-08-01",
          endDate: "2026-08-02",
        },
      ],
      [{ id: APPROVAL_ID }],
      [{ id: "bal-1" }],
      [], // conditional update failed
      [], // balance row missing
    );

    await expect(
      decideLeave(APPROVER, ORG, {
        approvalId: APPROVAL_ID,
        decision: "approve",
      }),
    ).rejects.toThrow(NotFoundError);
  });
});

describe("getEmployeeLeaveBalance", () => {
  it("scopes balance to the requested employeeId and year, returning defaults when absent", async () => {
    fake.rows.push([]);
    const def = await getEmployeeLeaveBalance(USER, ORG, EMP_ID, 2026);
    expect(def).toEqual({
      orgId: ORG,
      employeeId: EMP_ID,
      year: 2026,
      cutiRemaining: 12,
      izinRemaining: 12,
    });
    expect(fake.queries[0].params).toEqual([ORG, EMP_ID, 2026, 1]);

    fake.rows.push([
      {
        orgId: ORG,
        employeeId: EMP_ID,
        year: 2026,
        cutiRemaining: 8,
        izinRemaining: 10,
      },
    ]);
    const saved = await getEmployeeLeaveBalance(USER, ORG, EMP_ID, 2026);
    expect(saved.cutiRemaining).toBe(8);
    expect(saved.izinRemaining).toBe(10);
  });

  it("enforces employee ownership for members and allows admins to view any employee", async () => {
    fake.getEmployee.mockResolvedValue({
      id: EMP_ID,
      orgId: ORG,
      userId: OTHER_USER,
      name: "Lain",
    });

    await expect(
      getEmployeeLeaveBalance(USER, ORG, EMP_ID, 2026),
    ).rejects.toThrow(OrgScopeError);

    fake.requireOrgRole.mockResolvedValue({ role: "admin" });
    fake.rows.push([]);
    await expect(
      getEmployeeLeaveBalance(USER, ORG, EMP_ID, 2026),
    ).resolves.toMatchObject({ employeeId: EMP_ID, cutiRemaining: 12 });
  });

  it("throws NotFoundError when target employee does not exist in org", async () => {
    fake.getEmployee.mockResolvedValue(null);
    await expect(
      getEmployeeLeaveBalance(USER, ORG, EMP_ID, 2026),
    ).rejects.toThrow(NotFoundError);
  });
});

describe("listLeaveRequests & countPendingLeaves", () => {
  it("reads leave requests and pending counts scoped to org", async () => {
    const req = createApproval({
      requestId: "LV-1",
      requestedBy: USER,
      chain: [{ approverId: APPROVER, label: "Atasan" }],
    });
    fake.rows.push([
      {
        leave: {
          id: "lv-1",
          orgId: ORG,
          employeeId: EMP_ID,
          type: "cuti",
          startDate: "2026-08-01",
          endDate: "2026-08-02",
          reason: null,
          attachmentUrl: null,
          approvalId: APPROVAL_ID,
          createdAt: new Date("2026-08-01T00:00:00Z"),
        },
        requesterName: "Budi",
        state: req,
      },
    ]);
    const list = await listLeaveRequests(USER, ORG);
    expect(list[0]).toMatchObject({
      requesterName: "Budi",
      status: "pending",
      currentApproverId: APPROVER,
    });

    fake.rows.push([{ n: 4 }]);
    await expect(countPendingLeaves(USER, ORG)).resolves.toBe(4);
  });
});
