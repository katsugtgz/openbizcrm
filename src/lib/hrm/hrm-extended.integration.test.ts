import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { organizations, users } from "@/db/schema";
import { OrgScopeError } from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";

const itDb = process.env.RUN_DB_TESTS === "1" ? it : it.skip;

type OrgRepo = typeof import("@/lib/repos/org-repo");
type UserRepo = typeof import("@/lib/repos/user-repo");
type BranchRepo = typeof import("@/lib/repos/branch-repo");
type MemberRepo = typeof import("@/lib/repos/member-repo");
type HrmRepo = typeof import("@/lib/repos/hrm-repo");
type ShiftsSvc = typeof import("@/lib/hrm/shifts-service");
type WfhSvc = typeof import("@/lib/hrm/wfh-service");
type VisitsSvc = typeof import("@/lib/hrm/visits-service");
type ReimbSvc = typeof import("@/lib/hrm/reimbursement-service");
type CanteenSvc = typeof import("@/lib/hrm/canteen-service");
type RecSvc = typeof import("@/lib/hrm/recruitment-service");
type SavLoanSvc = typeof import("@/lib/hrm/savings-loans-service");

describe("hrm extended modules integration", () => {
  const suffix = `${Date.now().toString(36)}-m2`;
  let db!: Awaited<ReturnType<() => Promise<typeof import("@/db")>>>["db"];
  let createOrg!: OrgRepo["createOrg"];
  let createUser!: UserRepo["createUser"];
  let createBranch!: BranchRepo["createBranch"];
  let addMember!: MemberRepo["addMember"];
  let createEmployee!: HrmRepo["createEmployee"];
  let getLeaveBalance!: HrmRepo["getLeaveBalance"];

  let shiftsSvc!: ShiftsSvc;
  let wfhSvc!: WfhSvc;
  let visitsSvc!: VisitsSvc;
  let reimbSvc!: ReimbSvc;
  let canteenSvc!: CanteenSvc;
  let recSvc!: RecSvc;
  let savLoanSvc!: SavLoanSvc;

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    ({ db } = await import("@/db"));
    ({ createOrg } = await import("@/lib/repos/org-repo"));
    ({ createUser } = await import("@/lib/repos/user-repo"));
    ({ createBranch } = await import("@/lib/repos/branch-repo"));
    ({ addMember } = await import("@/lib/repos/member-repo"));
    ({ createEmployee, getLeaveBalance } =
      await import("@/lib/repos/hrm-repo"));

    shiftsSvc = await import("@/lib/hrm/shifts-service");
    wfhSvc = await import("@/lib/hrm/wfh-service");
    visitsSvc = await import("@/lib/hrm/visits-service");
    reimbSvc = await import("@/lib/hrm/reimbursement-service");
    canteenSvc = await import("@/lib/hrm/canteen-service");
    recSvc = await import("@/lib/hrm/recruitment-service");
    savLoanSvc = await import("@/lib/hrm/savings-loans-service");
  });

  afterAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    for (const id of createdOrgIds) {
      await db.delete(organizations).where(eq(organizations.id, id));
    }
    for (const id of createdUserIds) {
      await db.delete(users).where(eq(users.id, id));
    }
  });

  itDb(
    "end-to-end roundtrip across all 7 HRM modules + tenant isolation",
    async () => {
      const owner = await createUser({
        workosUserId: `it-m2-owner-${suffix}`,
        email: `it-m2-owner-${suffix}@test.id`,
        name: "Owner M2",
      });
      const admin = await createUser({
        workosUserId: `it-m2-admin-${suffix}`,
        email: `it-m2-admin-${suffix}@test.id`,
        name: "Admin M2",
      });
      const member = await createUser({
        workosUserId: `it-m2-member-${suffix}`,
        email: `it-m2-member-${suffix}@test.id`,
        name: "Member M2",
      });
      const outsider = await createUser({
        workosUserId: `it-m2-outsider-${suffix}`,
        email: `it-m2-outsider-${suffix}@test.id`,
        name: "Outsider M2",
      });
      createdUserIds.push(owner.id, admin.id, member.id, outsider.id);

      const org = await createOrg(
        { name: "Org M2", slug: `it-m2-${suffix}` },
        owner.id,
      );
      const otherOrg = await createOrg(
        { name: "Other M2", slug: `it-m2-other-${suffix}` },
        outsider.id,
      );
      createdOrgIds.push(org.id, otherOrg.id);

      await addMember(owner.id, org.id, admin.id, "admin");
      await addMember(owner.id, org.id, member.id, "member");

      const branch = await createBranch(owner.id, org.id, {
        name: "Cabang Utama",
      });
      const empMember = await createEmployee(owner.id, org.id, {
        branchId: branch.id,
        employeeNo: "EMP-M2-1",
        name: "Member M2",
        baseSalary: 8_000_000,
        linkedUserId: member.id,
      });
      const empAdmin = await createEmployee(owner.id, org.id, {
        branchId: branch.id,
        employeeNo: "EMP-M2-2",
        name: "Admin M2",
        baseSalary: 12_000_000,
        linkedUserId: admin.id,
      });

      // 1. Shifts
      const shift = await shiftsSvc.createValidatedShift(owner.id, org.id, {
        name: "Shift Pagi",
        startTime: "08:00",
        endTime: "16:00",
      });
      await expect(
        shiftsSvc.assignShift(member.id, org.id, {
          employeeId: empMember.id,
          shiftId: shift.id,
          effectiveDate: "2026-12-01",
        }),
      ).rejects.toThrow(OrgScopeError);

      await shiftsSvc.assignShift(owner.id, org.id, {
        employeeId: empMember.id,
        shiftId: shift.id,
        branchId: branch.id,
        effectiveDate: "2026-12-01",
      });
      await shiftsSvc.assignShift(owner.id, org.id, {
        employeeId: empAdmin.id,
        shiftId: shift.id,
        effectiveDate: "2026-12-01",
      });
      const memberAssignments = await shiftsSvc.listShiftAssignments(
        member.id,
        org.id,
      );
      expect(memberAssignments).toHaveLength(1);
      expect(memberAssignments[0]?.employeeId).toBe(empMember.id);
      const adminAssignments = await shiftsSvc.listShiftAssignments(
        admin.id,
        org.id,
      );
      expect(adminAssignments).toHaveLength(2);

      // 2. WFH / WFA
      const balBefore = await getLeaveBalance(org.id, empMember.id, 2026);
      const wfa = await wfhSvc.submitRemoteRequest(member.id, org.id, {
        mode: "wfa",
        startDate: "2026-12-04",
        endDate: "2026-12-05",
        locationNote: "Bandung",
        reason: "Kunjungan mitra",
        approverId: admin.id,
      });
      // Overlapping WFH rejected
      await expect(
        wfhSvc.submitRemoteRequest(member.id, org.id, {
          mode: "wfh",
          startDate: "2026-12-05",
          endDate: "2026-12-06",
          approverId: admin.id,
        }),
      ).rejects.toThrow(ValidationError);

      const wfaDecision = await wfhSvc.actRemoteRequest(
        admin.id,
        org.id,
        wfa.request.id,
        "approve",
      );
      expect(wfaDecision.status).toBe("approved");
      const balAfter = await getLeaveBalance(org.id, empMember.id, 2026);
      expect(balAfter.cutiRemaining).toBe(balBefore.cutiRemaining);
      expect(balAfter.izinRemaining).toBe(balBefore.izinRemaining);

      const activeToday = await wfhSvc.listActiveRemoteStaff(
        member.id,
        org.id,
        "2026-12-04",
      );
      expect(activeToday).toHaveLength(1);
      expect(activeToday[0]?.mode).toBe("wfa");

      // 3. Field Visits
      const visit = await visitsSvc.logFieldVisit(member.id, org.id, {
        clientName: "PT Klien Nusantara",
        locationLabel: "Gedung Cyber Lt 5",
        latitude: -6.24,
        longitude: 106.82,
        notes: "Demo produk",
      });
      expect(visit.latitude).toBe("-6.240000");
      await expect(
        visitsSvc.listFieldVisits(outsider.id, org.id),
      ).rejects.toThrow(OrgScopeError);
      const visitsList = await visitsSvc.listFieldVisits(member.id, org.id);
      expect(visitsList).toHaveLength(1);

      // 4. Reimbursement & Kas Bon
      const { reimbursement } = await reimbSvc.submitReimbursement(
        member.id,
        org.id,
        {
          kind: "reimbursement",
          title: "Tiket Kereta",
          amount: 450_000,
          expenseDate: "2026-12-04",
          approverId: admin.id,
        },
      );
      await expect(
        reimbSvc.markReimbursementPaid(admin.id, org.id, reimbursement.id),
      ).rejects.toThrow(ValidationError);
      await reimbSvc.actReimbursementApproval(
        admin.id,
        org.id,
        reimbursement.id,
        "approve",
      );
      const paid = await reimbSvc.markReimbursementPaid(
        admin.id,
        org.id,
        reimbursement.id,
      );
      expect(paid.paidAt).toBeTruthy();
      await expect(
        reimbSvc.markReimbursementPaid(admin.id, org.id, reimbursement.id),
      ).rejects.toThrow(ValidationError);

      // 5. Canteen
      const menu = await canteenSvc.createCanteenMenu(admin.id, org.id, {
        name: "Nasi Padang",
        price: 25_000,
      });
      const { claim } = await canteenSvc.claimMeal(member.id, org.id, {
        menuId: menu.id,
        claimDate: "2026-12-04",
        approverId: admin.id,
      });
      expect(claim.amount).toBe(25_000);
      await canteenSvc.actCanteenClaim(admin.id, org.id, claim.id, "approve");
      await canteenSvc.toggleCanteenMenuAvailability(
        admin.id,
        org.id,
        menu.id,
        false,
      );
      await expect(
        canteenSvc.claimMeal(member.id, org.id, {
          menuId: menu.id,
          claimDate: "2026-12-04",
          approverId: admin.id,
        }),
      ).rejects.toThrow(ValidationError);

      // 6. E-Recruitment + Onboarding
      const job = await recSvc.createJobPosting(admin.id, org.id, {
        title: "Frontend Engineer",
        branchId: branch.id,
      });
      const cand = await recSvc.addCandidate(admin.id, org.id, {
        jobId: job.id,
        name: "Sinta Kandidat",
        email: "sinta@example.com",
        phone: "081234567890",
      });
      // Invalid skip
      await expect(
        recSvc.advanceCandidateStage(admin.id, org.id, cand.id, "offer"),
      ).rejects.toThrow(ValidationError);
      await recSvc.advanceCandidateStage(
        admin.id,
        org.id,
        cand.id,
        "screening",
      );
      await recSvc.advanceCandidateStage(
        admin.id,
        org.id,
        cand.id,
        "interview",
        {
          interviewAt: "2026-12-10T10:00:00+07:00",
        },
      );
      await recSvc.advanceCandidateStage(admin.id, org.id, cand.id, "offer");
      const onboarded = await recSvc.onboardCandidate(
        admin.id,
        org.id,
        cand.id,
        {
          employeeNo: "EMP-M2-NEW",
          baseSalary: 9_500_000,
          taxStatus: "TK0",
        },
      );
      expect(onboarded.candidate.stage).toBe("hired");
      expect(onboarded.candidate.employeeId).toBe(onboarded.employee.id);
      expect(onboarded.employee.baseSalary).toBe(9_500_000);

      await recSvc.closeJobPosting(admin.id, org.id, job.id);
      await expect(
        recSvc.addCandidate(admin.id, org.id, {
          jobId: job.id,
          name: "Telat",
          email: "telat@example.com",
        }),
      ).rejects.toThrow(ValidationError);

      // 7. Savings & Loans
      const dep = await savLoanSvc.recordSaving(admin.id, org.id, {
        employeeId: empMember.id,
        kind: "deposit",
        amount: 1_000_000,
        note: "Setoran awal",
      });
      expect(dep.balanceAfter).toBe(1_000_000);
      await expect(
        savLoanSvc.recordSaving(admin.id, org.id, {
          employeeId: empMember.id,
          kind: "withdrawal",
          amount: 1_200_000,
        }),
      ).rejects.toThrow(ValidationError);
      const wd = await savLoanSvc.recordSaving(admin.id, org.id, {
        employeeId: empMember.id,
        kind: "withdrawal",
        amount: 400_000,
      });
      expect(wd.balanceAfter).toBe(600_000);

      const { loan } = await savLoanSvc.requestLoan(member.id, org.id, {
        principalAmount: 2_000_000,
        installmentsTotal: 2,
        purpose: "Renovasi rumah",
        approverId: admin.id,
      });
      expect(loan.monthlyInstallment).toBe(1_000_000);

      const loanAct = await savLoanSvc.actLoanApproval(
        admin.id,
        org.id,
        loan.id,
        "approve",
      );
      expect(loanAct.status).toBe("active");

      const activeInstallments =
        await savLoanSvc.listActiveLoanInstallmentsForOrg(org.id);
      expect(activeInstallments).toHaveLength(1);
      expect(activeInstallments[0]?.monthlyInstallment).toBe(1_000_000);

      const inst1 = await savLoanSvc.recordLoanInstallment(
        admin.id,
        org.id,
        loan.id,
      );
      expect(inst1.installmentsPaid).toBe(1);
      expect(inst1.status).toBe("active");

      const inst2 = await savLoanSvc.recordLoanInstallment(
        admin.id,
        org.id,
        loan.id,
      );
      expect(inst2.installmentsPaid).toBe(2);
      expect(inst2.status).toBe("paid");

      const activeAfterPaid = await savLoanSvc.listActiveLoanInstallmentsForOrg(
        org.id,
      );
      expect(activeAfterPaid).toHaveLength(0);
    },
  );
});
