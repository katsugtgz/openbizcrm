import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { crmDeals, orgMemberships, organizations, users } from "@/db/schema";

const itDb = process.env.RUN_DB_TESTS === "1" ? it : it.skip;

describe("Gate 2 Challenger: Security & Bughunt Batch-2 DB Probes", () => {
  const suffix = `chal_${Date.now().toString(36)}`;
  let db!: (typeof import("@/db"))["db"];
  let createUser!: (typeof import("@/lib/repos/user-repo"))["createUser"];
  let createOrg!: (typeof import("@/lib/repos/org-repo"))["createOrg"];
  let addMember!: (typeof import("@/lib/repos/member-repo"))["addMember"];
  let removeMember!: (typeof import("@/lib/repos/member-repo"))["removeMember"];
  let crm!: typeof import("@/lib/repos/crm-repo");
  let deals!: typeof import("@/lib/deals/service");
  let hrm!: typeof import("@/lib/repos/hrm-repo");
  let wfh!: typeof import("@/lib/hrm/wfh-service");
  let payroll!: typeof import("@/lib/payroll/service");
  let reviewSvc!: typeof import("@/lib/review/service");
  let verifyAssignmentToken!: (typeof import("@/app/r/[slug]/guard"))["verifyAssignmentToken"];
  let NotFoundError!: (typeof import("@/lib/org-scope"))["NotFoundError"];
  let OrgScopeError!: (typeof import("@/lib/org-scope"))["OrgScopeError"];

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    ({ db } = await import("@/db"));
    ({ createUser } = await import("@/lib/repos/user-repo"));
    ({ createOrg } = await import("@/lib/repos/org-repo"));
    ({ addMember, removeMember } = await import("@/lib/repos/member-repo"));
    crm = await import("@/lib/repos/crm-repo");
    deals = await import("@/lib/deals/service");
    hrm = await import("@/lib/repos/hrm-repo");
    wfh = await import("@/lib/hrm/wfh-service");
    payroll = await import("@/lib/payroll/service");
    reviewSvc = await import("@/lib/review/service");
    ({ verifyAssignmentToken } = await import("@/app/r/[slug]/guard"));
    ({ NotFoundError, OrgScopeError } = await import("@/lib/org-scope"));
  });

  afterAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    for (const id of createdOrgIds) {
      await db.delete(organizations).where(eq(organizations.id, id));
    }
    for (const id of createdUserIds) {
      await db.delete(users).where(eq(users.id, id));
    }
    vi.doUnmock("next/headers");
    vi.doUnmock("next/cache");
    vi.doUnmock("@/lib/auth");
    vi.resetModules();
  });

  itDb(
    "ob_active_org non-member & switchOrgAction cross-org rejection",
    async () => {
      const userA = await createUser({
        workosUserId: `${suffix}-sw-a`,
        email: `${suffix}-sw-a@test.id`,
      });
      const userB = await createUser({
        workosUserId: `${suffix}-sw-b`,
        email: `${suffix}-sw-b@test.id`,
      });
      createdUserIds.push(userA.id, userB.id);

      const orgA = await createOrg(
        { name: "Org A", slug: `${suffix}-orga` },
        userA.id,
      );
      const orgB = await createOrg(
        { name: "Org B", slug: `${suffix}-orgb` },
        userB.id,
      );
      createdOrgIds.push(orgA.id, orgB.id);

      await db
        .update(users)
        .set({ currentOrgId: orgA.id })
        .where(eq(users.id, userA.id));

      const workosIdA = userA.workosUserId ?? `${suffix}-sw-a`;
      const emailA = userA.email ?? `${suffix}-sw-a@test.id`;

      // Forged ob_active_org pointing to orgB (userA has NO membership in orgB).
      const setCookieMock = vi.fn();
      vi.doMock("next/headers", () => ({
        cookies: async () => ({
          get: (name: string) =>
            name === "ob_active_org" ? { value: orgB.id } : undefined,
          set: setCookieMock,
        }),
      }));
      vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
      vi.doMock("@/lib/auth", () => ({
        fakeSessionActive: () => true,
        session: {
          getSession: async () => ({
            id: workosIdA,
            email: emailA,
            sessionId: "sess-a",
          }),
        },
      }));
      vi.resetModules();

      const { resolveSessionIds } = await import("@/lib/auth/ids");
      const resolved = await resolveSessionIds({
        id: workosIdA,
        email: emailA,
        sessionId: "sess-a",
      });
      // Must NOT resolve to orgB!
      expect(resolved).toEqual({ userId: userA.id, orgId: orgA.id });

      // switchOrgAction attempting to switch userA into orgB must fail closed.
      const { switchOrgAction } = await import("@/app/actions/switch-org");
      const fd = new FormData();
      fd.set("orgId", orgB.id);
      const swRes = await switchOrgAction(fd);
      expect(swRes).toEqual({ ok: false, error: "Akses ditolak." });
      expect(setCookieMock).not.toHaveBeenCalled();

      const [reloaded] = await db
        .select({ currentOrgId: users.currentOrgId })
        .from(users)
        .where(eq(users.id, userA.id))
        .limit(1);
      expect(reloaded.currentOrgId).toBe(orgA.id);

      vi.doUnmock("next/headers");
      vi.doUnmock("next/cache");
      vi.doUnmock("@/lib/auth");
      vi.resetModules();
    },
  );

  itDb(
    "H9: DB FK restricts direct delete on org_memberships when review_assignments exist",
    async () => {
      const owner = await createUser({
        workosUserId: `${suffix}-h9-o`,
        email: `${suffix}-h9-o@test.id`,
      });
      const reviewer = await createUser({
        workosUserId: `${suffix}-h9-r`,
        email: `${suffix}-h9-r@test.id`,
      });
      const reviewee = await createUser({
        workosUserId: `${suffix}-h9-e`,
        email: `${suffix}-h9-e@test.id`,
      });
      createdUserIds.push(owner.id, reviewer.id, reviewee.id);

      const org = await createOrg(
        { name: "H9 FK Org", slug: `${suffix}-h9` },
        owner.id,
      );
      createdOrgIds.push(org.id);
      await addMember(owner.id, org.id, reviewer.id, "member");
      await addMember(owner.id, org.id, reviewee.id, "member");

      const form = await reviewSvc.createForm(owner.id, org.id, {
        title: "Form H9",
        fields: [
          {
            key: "q1",
            label: "Skor",
            type: "number",
            required: true,
            min: 1,
            max: 5,
          },
        ],
      });
      const active = await reviewSvc.publishForm(owner.id, org.id, form.id);
      const period = await reviewSvc.createPeriod(owner.id, org.id, {
        formId: active.id,
        title: "P1",
      });
      await reviewSvc.assignReviewers(owner.id, org.id, period.id, [
        {
          reviewerUserId: reviewer.id,
          revieweeUserId: reviewee.id,
          relation: "peer",
        },
      ]);

      // H5: removeMember soft-revokes access via revokedAt while keeping FK integrity.
      const { requireOrgRole, OrgScopeError: FreshOrgScopeError } =
        await import("@/lib/org-scope");
      await removeMember(owner.id, org.id, reviewer.id);
      await expect(
        requireOrgRole(reviewer.id, org.id, "member"),
      ).rejects.toThrow(FreshOrgScopeError);

      // Even bypassing removeMember, DB ON DELETE RESTRICT must reject with 23503.
      await expect(
        db
          .delete(orgMemberships)
          .where(
            and(
              eq(orgMemberships.orgId, org.id),
              eq(orgMemberships.userId, reviewee.id),
            ),
          ),
      ).rejects.toThrow();
      // M8: Direct user deletion is also blocked by ON DELETE RESTRICT.
      await expect(
        db.delete(users).where(eq(users.id, reviewee.id)),
      ).rejects.toThrow();
    },
  );

  itDb(
    "H12 + M2 + M3 + M11: cross-member deal denial, payslip scoping, publicToken vs raw id, concurrent leave & WFH overlap",
    async () => {
      const owner = await createUser({
        workosUserId: `${suffix}-all-o`,
        email: `${suffix}-all-o@test.id`,
      });
      const member1 = await createUser({
        workosUserId: `${suffix}-all-m1`,
        email: `${suffix}-all-m1@test.id`,
      });
      const member2 = await createUser({
        workosUserId: `${suffix}-all-m2`,
        email: `${suffix}-all-m2@test.id`,
      });
      createdUserIds.push(owner.id, member1.id, member2.id);

      const org = await createOrg(
        { name: "All Probes Org", slug: `${suffix}-all` },
        owner.id,
      );
      createdOrgIds.push(org.id);
      await addMember(owner.id, org.id, member1.id, "member");
      await addMember(owner.id, org.id, member2.id, "member");

      // --- H12 ---
      const company = await crm.createCompany(member1.id, org.id, {
        name: "PT Probe",
      });
      const { pipeline, stages } = await crm.getOrCreateDefaultPipeline(
        org.id,
        company.id,
      );
      const deal = await crm.createDeal(member1.id, org.id, {
        pipelineId: pipeline.id,
        stageId: stages[0].id,
        companyId: company.id,
        title: "Deal Member 1",
        value: 2_500_000,
      });
      expect(deal.ownerUserId).toBe(member1.id);

      await expect(
        crm.moveDeal(member2.id, org.id, deal.id, stages[1].id),
      ).rejects.toThrow(OrgScopeError);
      await expect(crm.deleteDeal(member2.id, org.id, deal.id)).rejects.toThrow(
        OrgScopeError,
      );
      await expect(
        deals.closeDeal(member2.id, org.id, deal.id, "lost"),
      ).rejects.toThrow(OrgScopeError);

      // Verify deal was untouched.
      const [dealRow] = await db
        .select()
        .from(crmDeals)
        .where(eq(crmDeals.id, deal.id))
        .limit(1);
      expect(dealRow.stageId).toBe(stages[0].id);
      expect(dealRow.status).toBe("open");

      // --- M2 ---
      const emp1 = await hrm.createEmployee(owner.id, org.id, {
        employeeNo: "PR-1",
        name: "Emp Satu",
        taxStatus: "TK0",
        baseSalary: 5_000_000,
        hireDate: "2024-01-01",
        linkedUserId: member1.id,
      });
      await hrm.createEmployee(owner.id, org.id, {
        employeeNo: "PR-2",
        name: "Emp Dua",
        taxStatus: "TK0",
        baseSalary: 7_000_000,
        hireDate: "2024-01-01",
        linkedUserId: member2.id,
      });
      const { run } = await payroll.runPayroll(owner.id, org.id, {
        year: 2026,
        month: 7,
      });
      expect(await payroll.listPayslips(owner.id, org.id, run.id)).toHaveLength(
        2,
      );
      const m1Slips = await payroll.listPayslips(member1.id, org.id, run.id);
      expect(m1Slips).toHaveLength(1);
      expect(m1Slips[0].employeeId).toBe(emp1.id);

      // --- M3 ---
      const form = await reviewSvc.createForm(owner.id, org.id, {
        title: "Form M3",
        fields: [
          {
            key: "score",
            label: "Skor",
            type: "number",
            required: true,
            min: 1,
            max: 5,
          },
        ],
      });
      const pub = await reviewSvc.publishForm(owner.id, org.id, form.id);
      const period = await reviewSvc.createPeriod(owner.id, org.id, {
        formId: pub.id,
        title: "Period M3",
      });
      const [assignment] = await reviewSvc.assignReviewers(
        owner.id,
        org.id,
        period.id,
        [
          {
            reviewerUserId: member1.id,
            revieweeUserId: member2.id,
            relation: "peer",
          },
        ],
      );
      expect(assignment.publicToken).not.toBe(assignment.id);
      expect(await verifyAssignmentToken(assignment.id, pub.id, org.id)).toBe(
        false,
      );
      expect(
        await verifyAssignmentToken(assignment.publicToken, pub.id, org.id),
      ).toBe(true);
      await expect(
        reviewSvc.submitPublicResponse(pub.slug!, assignment.id, { score: 5 }),
      ).rejects.toThrow(NotFoundError);
      const submitted = await reviewSvc.submitPublicResponse(
        pub.slug!,
        assignment.publicToken,
        { score: 5 },
      );
      expect(submitted.assignmentId).toBe(assignment.id);

      // --- M11 (5-way concurrent cuti + WFH/WFA overlap) ---
      const burst = await Promise.allSettled([
        hrm.createLeaveRequest(member1.id, org.id, {
          employeeId: emp1.id,
          type: "cuti",
          startDate: "2026-11-10",
          endDate: "2026-11-12",
          approverId: owner.id,
        }),
        hrm.createLeaveRequest(member1.id, org.id, {
          employeeId: emp1.id,
          type: "cuti",
          startDate: "2026-11-11",
          endDate: "2026-11-13",
          approverId: owner.id,
        }),
        hrm.createLeaveRequest(member1.id, org.id, {
          employeeId: emp1.id,
          type: "izin",
          startDate: "2026-11-12",
          endDate: "2026-11-14",
          approverId: owner.id,
        }),
        wfh.submitRemoteRequest(member1.id, org.id, {
          mode: "wfh",
          startDate: "2026-11-10",
          endDate: "2026-11-10",
          approverId: owner.id,
        }),
        wfh.submitRemoteRequest(member1.id, org.id, {
          mode: "wfa",
          startDate: "2026-11-12",
          endDate: "2026-11-12",
          locationNote: "Bandung",
          approverId: owner.id,
        }),
      ]);
      expect(burst.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(burst.filter((r) => r.status === "rejected")).toHaveLength(4);
    },
  );
});
