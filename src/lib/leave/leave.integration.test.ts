import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { approvalRequests, employees, organizations, users } from "@/db/schema";
import { OrgScopeError } from "@/lib/org-scope";

// DB-touching modules load ONLY when RUN_DB_TESTS=1: static top-level
// @/db / repo imports would initialize the database stack even when the
// suite is skipped (cubic P2 repos.integration.test.ts:4).
type LeaveService = typeof import("./service");
type OrgRepo = typeof import("@/lib/repos/org-repo");
type UserRepo = typeof import("@/lib/repos/user-repo");
type MemberRepo = typeof import("@/lib/repos/member-repo");
type HrmRepo = typeof import("@/lib/repos/hrm-repo");

const itDb = process.env.RUN_DB_TESTS === "1" ? it : it.skip;

describe("leave service integration", () => {
  const suffix = Date.now().toString(36);
  let db!: Awaited<ReturnType<() => Promise<typeof import("@/db")>>>["db"];
  let createUser!: UserRepo["createUser"];
  let createOrg!: OrgRepo["createOrg"];
  let addMember!: MemberRepo["addMember"];
  let getEmployeeByUser!: HrmRepo["getEmployeeByUser"];
  let submitLeave!: LeaveService["submitLeave"];
  let decideLeave!: LeaveService["decideLeave"];
  let listLeaveRequests!: LeaveService["listLeaveRequests"];
  let getEmployeeLeaveBalance!: LeaveService["getEmployeeLeaveBalance"];
  let countPendingLeaves!: LeaveService["countPendingLeaves"];
  let InsufficientBalanceError!: LeaveService["InsufficientBalanceError"];

  beforeAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    ({ db } = await import("@/db"));
    ({ createUser } = await import("@/lib/repos/user-repo"));
    ({ createOrg } = await import("@/lib/repos/org-repo"));
    ({ addMember } = await import("@/lib/repos/member-repo"));
    ({ getEmployeeByUser } = await import("@/lib/repos/hrm-repo"));
    ({
      submitLeave,
      decideLeave,
      listLeaveRequests,
      getEmployeeLeaveBalance,
      countPendingLeaves,
      InsufficientBalanceError,
    } = await import("./service"));
  });

  // Roundtrip may fail midway; every created resource is tracked at creation
  // time so cleanup removes each independently of orgId (cubic P2 :129).
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  afterAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    for (const id of createdOrgIds) {
      await db
        .delete(approvalRequests)
        .where(eq(approvalRequests.organizationId, id));
      await db.delete(organizations).where(eq(organizations.id, id));
    }
    for (const id of createdUserIds) {
      await db.delete(users).where(eq(users.id, id));
    }
  });

  itDb(
    "submitLeave + decideLeave + InsufficientBalanceError roundtrip",
    async () => {
      const owner = await createUser({
        workosUserId: `lv2-owner-${suffix}`,
        email: `lv2-owner-${suffix}@test.id`,
      });
      createdUserIds.push(owner.id);
      const approver = await createUser({
        workosUserId: `lv2-appr-${suffix}`,
        email: `lv2-appr-${suffix}@test.id`,
      });
      createdUserIds.push(approver.id);
      const org = await createOrg(
        { name: "Leave Org 2", slug: `lv2-org-${suffix}` },
        owner.id,
      );
      createdOrgIds.push(org.id);
      await addMember(owner.id, org.id, approver.id, "admin");

      const [employee] = await db
        .insert(employees)
        .values({
          orgId: org.id,
          employeeNo: `EMP-LV2-${suffix}`,
          name: "Sari Cuti",
          baseSalary: 5_000_000,
          userId: owner.id,
        })
        .returning();

      const okSub = await submitLeave(owner.id, org.id, {
        employeeId: employee.id,
        type: "cuti",
        startDate: "2026-08-01",
        endDate: "2026-08-05",
        approverId: approver.id,
      });
      await decideLeave(approver.id, org.id, {
        approvalId: okSub.approvalId,
        decision: "approve",
      });
      expect(
        (await getEmployeeLeaveBalance(owner.id, org.id, employee.id, 2026))
          .cutiRemaining,
      ).toBe(7);

      const overSub = await submitLeave(owner.id, org.id, {
        employeeId: employee.id,
        type: "cuti",
        startDate: "2026-09-01",
        endDate: "2026-09-10",
        approverId: approver.id,
      });
      await expect(
        decideLeave(approver.id, org.id, {
          approvalId: overSub.approvalId,
          decision: "approve",
        }),
      ).rejects.toThrow(InsufficientBalanceError);

      // Saldo tak berubah setelah approval gagal karena overdraft.
      expect(
        (await getEmployeeLeaveBalance(owner.id, org.id, employee.id, 2026))
          .cutiRemaining,
      ).toBe(7);
    },
  );

  itDb(
    "submit, list with joined state, countPendingLeaves, balance & org guards",
    async () => {
      const owner = await createUser({
        workosUserId: `lv-owner-${suffix}`,
        email: `lv-owner-${suffix}@test.id`,
      });
      createdUserIds.push(owner.id);
      const approver = await createUser({
        workosUserId: `lv-appr-${suffix}`,
        email: `lv-appr-${suffix}@test.id`,
      });
      createdUserIds.push(approver.id);
      const org = await createOrg(
        { name: "Leave Org", slug: `lv-org-${suffix}` },
        owner.id,
      );
      createdOrgIds.push(org.id);
      await addMember(owner.id, org.id, approver.id, "admin");

      // outsider: user WITHOUT membership — must be rejected everywhere
      const outsider = await createUser({
        workosUserId: `lv-out-${suffix}`,
        email: `lv-out-${suffix}@test.id`,
      });
      createdUserIds.push(outsider.id);

      const [employee] = await db
        .insert(employees)
        .values({
          orgId: org.id,
          employeeNo: `EMP-LV-${suffix}`,
          name: "Budi Cuti",
          baseSalary: 5_000_000,
          userId: owner.id,
        })
        .returning();

      const { request, approvalId } = await submitLeave(owner.id, org.id, {
        type: "cuti",
        startDate: "2026-07-10",
        endDate: "2026-07-12",
        reason: "acara keluarga",
        approverId: approver.id,
      });
      expect(request.approvalId).toBe(approvalId);
      expect(request.startDate).toBe("2026-07-10");

      const listed = await listLeaveRequests(owner.id, org.id);
      expect(listed).toHaveLength(1);
      expect(listed[0].requesterName).toBe("Budi Cuti");
      expect(listed[0].status).toBe("pending");
      expect(listed[0].currentApproverId).toBe(approver.id);
      expect(await countPendingLeaves(owner.id, org.id)).toBe(1);

      // org scope guard
      await expect(listLeaveRequests(outsider.id, org.id)).rejects.toThrow(
        OrgScopeError,
      );
      await expect(
        submitLeave(outsider.id, org.id, {
          employeeId: employee.id,
          type: "cuti",
          startDate: "2026-08-01",
          endDate: "2026-08-02",
          approverId: approver.id,
        }),
      ).rejects.toThrow(OrgScopeError);

      // employee balance defaults & post-approve deduction
      const bal0 = await getEmployeeLeaveBalance(
        owner.id,
        org.id,
        employee.id,
        2026,
      );
      expect(bal0.cutiRemaining).toBe(12);
      await decideLeave(approver.id, org.id, {
        approvalId,
        decision: "approve",
      });
      const bal1 = await getEmployeeLeaveBalance(
        owner.id,
        org.id,
        employee.id,
        2026,
      );
      expect(bal1.cutiRemaining).toBe(9);
      expect(await countPendingLeaves(owner.id, org.id)).toBe(0);

      // employee lookup via hrm-repo (orgId, userId)
      expect((await getEmployeeByUser(org.id, owner.id))?.id).toBe(employee.id);
      const ghost = await createUser({
        workosUserId: `lv-ghost-${suffix}`,
        email: `lv-ghost-${suffix}@test.id`,
      });
      createdUserIds.push(ghost.id);
      expect(await getEmployeeByUser(org.id, ghost.id)).toBeNull();
    },
  );
});
