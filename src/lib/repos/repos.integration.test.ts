import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, and } from "drizzle-orm";
import {
  approvalRequests,
  auditLogs,
  orgMemberships,
  organizations,
  reviewAssignments,
  reviewForms,
  reviewPeriods,
  users,
} from "@/db/schema";
import { OrgScopeError, requireOrgRole } from "@/lib/org-scope";
import { NotFoundError, UUIDContractError } from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";
import { createApproval } from "@/lib/approval";

// DB-touching modules load ONLY when RUN_DB_TESTS=1: a static top-level
// @/db import would initialize the database stack even when the suite is
// skipped (cubic P2 repos.integration.test.ts:4).
type OrgRepo = typeof import("@/lib/repos/org-repo");
type UserRepo = typeof import("@/lib/repos/user-repo");
type MemberRepo = typeof import("@/lib/repos/member-repo");
type BranchRepo = typeof import("@/lib/repos/branch-repo");
type AuditRepo = typeof import("@/lib/repos/audit-repo");
type ApprovalStore = typeof import("@/lib/approval/store");

const itDb = process.env.RUN_DB_TESTS === "1" ? it : it.skip;

describe("repos integration", () => {
  const suffix = Date.now().toString(36);
  let db!: Awaited<ReturnType<() => Promise<typeof import("@/db")>>>["db"];
  let createOrg!: OrgRepo["createOrg"];
  let getOrgBySlug!: OrgRepo["getOrgBySlug"];
  let updateOrg!: OrgRepo["updateOrg"];
  let createUser!: UserRepo["createUser"];
  let getUserByEmail!: UserRepo["getUserByEmail"];
  let updateUser!: UserRepo["updateUser"];
  let addMember!: MemberRepo["addMember"];
  let LastOwnerError!: MemberRepo["LastOwnerError"];
  let listMembers!: MemberRepo["listMembers"];
  let removeMember!: MemberRepo["removeMember"];
  let updateMemberRole!: MemberRepo["updateMemberRole"];
  let createBranch!: BranchRepo["createBranch"];
  let getBranch!: BranchRepo["getBranch"];
  let listBranches!: BranchRepo["listBranches"];
  let updateBranch!: BranchRepo["updateBranch"];
  let listAuditLogs!: AuditRepo["listAuditLogs"];
  let recordAudit!: AuditRepo["recordAudit"];
  let ApprovalNotFoundError!: ApprovalStore["ApprovalNotFoundError"];
  let saveApprovalRequest!: ApprovalStore["saveApprovalRequest"];
  let getApprovalRequest!: ApprovalStore["getApprovalRequest"];
  let getApprovalRequestByRowId!: ApprovalStore["getApprovalRequestByRowId"];

  beforeAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    ({ db } = await import("@/db"));
    ({ createOrg, getOrgBySlug, updateOrg } =
      await import("@/lib/repos/org-repo"));
    ({ createUser, getUserByEmail, updateUser } =
      await import("@/lib/repos/user-repo"));
    ({
      addMember,
      LastOwnerError,
      listMembers,
      removeMember,
      updateMemberRole,
    } = await import("@/lib/repos/member-repo"));
    ({ createBranch, getBranch, listBranches, updateBranch } =
      await import("@/lib/repos/branch-repo"));
    ({ listAuditLogs, recordAudit } = await import("@/lib/repos/audit-repo"));
    ({
      ApprovalNotFoundError,
      saveApprovalRequest,
      getApprovalRequest,
      getApprovalRequestByRowId,
    } = await import("@/lib/approval/store"));
  });

  // Every created resource is registered at creation time so cleanup deletes
  // each one independently of orgId — a roundtrip failing midway must not
  // leak rows (cubic P2 repos.integration.test.ts:129). Organizations first:
  // memberships/approvals/employees cascade off them.
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  const trackUser = (id: string) => createdUserIds.push(id);

  afterAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    for (const orgId of createdOrgIds) {
      await db.delete(organizations).where(eq(organizations.id, orgId));
    }
    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  itDb("org/member/branch/audit roundtrip", async () => {
    const owner = await createUser({
      workosUserId: `it-owner-${suffix}`,
      email: `it-owner-${suffix}@test.id`,
    });
    trackUser(owner.id);

    expect((await getUserByEmail(owner.email))?.id).toBe(owner.id);
    expect((await updateUser(owner.id, { name: "Pemilik IT" })).name).toBe(
      "Pemilik IT",
    );

    const org = await createOrg(
      { name: "IT Org", slug: `it-org-${suffix}` },
      owner.id,
    );
    createdOrgIds.push(org.id);
    expect((await getOrgBySlug(`it-org-${suffix}`))?.id).toBe(org.id);

    const outsider = await createUser({
      workosUserId: `it-out-${suffix}`,
      email: `it-out-${suffix}@test.id`,
    });
    trackUser(outsider.id);

    // ghost: a user with no membership anywhere, used for cross-role checks
    const ghost = await createUser({
      workosUserId: `it-ghost-${suffix}`,
      email: `it-ghost-${suffix}@test.id`,
    });
    trackUser(ghost.id);

    // member add + role guard: non-member cannot add
    await addMember(owner.id, org.id, outsider.id, "member");
    await expect(
      addMember(outsider.id, org.id, outsider.id, "admin"),
    ).rejects.toThrow(OrgScopeError);

    // cross-org guard: user without membership gets NO_MEMBERSHIP
    const nobody = await createUser({
      workosUserId: `it-nobody-${suffix}`,
      email: `it-nobody-${suffix}@test.id`,
    });
    trackUser(nobody.id);
    await expect(
      createBranch(nobody.id, org.id, { name: "x" }),
    ).rejects.toThrow(OrgScopeError);

    // privilege escalation: admin cannot mint an owner; owner can
    await addMember(owner.id, org.id, nobody.id, "member");
    await updateMemberRole(owner.id, org.id, nobody.id, "admin");
    await expect(
      addMember(nobody.id, org.id, nobody.id, "owner"),
    ).rejects.toThrow(OrgScopeError);
    await updateMemberRole(owner.id, org.id, nobody.id, "owner");

    // last-owner guard: dengan 2 owner, demote satu sah
    await updateMemberRole(owner.id, org.id, nobody.id, "member");
    // kini ownerId satu-satunya owner: demote/remove ditolak
    await expect(
      updateMemberRole(owner.id, org.id, owner.id, "member"),
    ).rejects.toThrow(/owner/i);
    await expect(removeMember(owner.id, org.id, owner.id)).rejects.toThrow(
      /owner/i,
    );

    const members = await listMembers(owner.id, org.id);
    expect(members).toHaveLength(3); // owner, outsider, nobody

    // branch: reads need membership, writes need admin
    const branch = await createBranch(owner.id, org.id, { name: "Pusat IT" });
    expect((await listBranches(owner.id, org.id)).map((b) => b.name)).toContain(
      "Pusat IT",
    );
    expect((await getBranch(owner.id, org.id, branch.id))?.name).toBe(
      "Pusat IT",
    );
    expect(
      await getBranch(owner.id, org.id, "00000000-0000-0000-0000-000000000000"),
    ).toBeNull();
    const renamed = await updateBranch(owner.id, org.id, branch.id, {
      address: "Jl. Jend. Sudirman No. 1",
    });
    expect(renamed.address).toBe("Jl. Jend. Sudirman No. 1");

    // member cannot manage branch structure; outsider cannot even read
    const memberUser = await createUser({
      workosUserId: `it-member-${suffix}`,
      email: `it-member-${suffix}@test.id`,
    });
    trackUser(memberUser.id);
    await addMember(owner.id, org.id, memberUser.id, "member");
    await expect(
      createBranch(memberUser.id, org.id, { name: "Cabang Member" }),
    ).rejects.toThrow(/INSUFFICIENT_ROLE|Peran/);
    await expect(
      updateBranch(memberUser.id, org.id, branch.id, { name: "x" }),
    ).rejects.toThrow(/INSUFFICIENT_ROLE|Peran/);
    // member can read; non-member cannot
    expect((await listBranches(memberUser.id, org.id)).length).toBe(1);
    await expect(listBranches(ghost.id, org.id)).rejects.toThrow(OrgScopeError);
    await expect(getBranch(ghost.id, org.id, branch.id)).rejects.toThrow(
      OrgScopeError,
    );

    // stale/foreign branch id is NotFound, not NO_MEMBERSHIP
    await expect(
      updateBranch(owner.id, org.id, "00000000-0000-0000-0000-000000000000", {
        name: "y",
      }),
    ).rejects.toThrow(NotFoundError);

    // audit
    await recordAudit({
      orgId: org.id,
      userId: owner.id,
      action: "it.test",
      entity: "branch",
      entityId: branch.id,
    });
    const logs = await listAuditLogs(owner.id, org.id);
    expect(logs.some((l) => l.action === "it.test")).toBe(true);

    // non-member (ghost, tanpa membership) tidak boleh baca audit
    await expect(listAuditLogs(ghost.id, org.id)).rejects.toThrow(
      OrgScopeError,
    );
    // audit attribution: a non-member org/user pair must be rejected, not
    // silently recorded under someone else's tenant history
    await expect(
      recordAudit({
        orgId: org.id,
        userId: ghost.id,
        action: "it.forged",
      }),
    ).rejects.toThrow(OrgScopeError);

    // recordAudit menerima executor tx: baris audit jadi atomik dengan
    // transaksi pemanggil (cubic P1 accounting:183 / invoicing:271 /
    // pos:57) — rollback tx menghapus audit, baris pre-commit tidak
    // terlihat di snapshot luar.
    let auditId!: string;
    await db.transaction(async (tx) => {
      const log = await recordAudit(
        {
          orgId: org.id,
          userId: owner.id,
          action: "it.tx.probe",
          entity: "branch",
          entityId: branch.id,
        },
        tx,
      );
      auditId = log.id;
      const [outside] = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.id, auditId));
      expect(outside).toBeUndefined(); // belum commit
    });
    const [committed] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.id, auditId));
    expect(committed?.action).toBe("it.tx.probe"); // commit bersama tx
  });

  itDb(
    "approval store: org-scoped reads/upserts + UUID contract on requireOrgRole",
    async () => {
      const owner = await createUser({
        workosUserId: `it-appr-owner-${suffix}`,
        email: `it-appr-owner-${suffix}@test.id`,
      });
      trackUser(owner.id);
      const otherOwner = await createUser({
        workosUserId: `it-appr-other-${suffix}`,
        email: `it-appr-other-${suffix}@test.id`,
      });
      trackUser(otherOwner.id);
      const org = await createOrg(
        { name: "Appr Org", slug: `it-appr-${suffix}` },
        owner.id,
      );
      createdOrgIds.push(org.id);
      const otherOrg = await createOrg(
        { name: "Appr Other", slug: `it-appr-other-${suffix}` },
        otherOwner.id,
      );
      createdOrgIds.push(otherOrg.id);

      // owner saves an approval in its org
      const req = createApproval({
        requestId: `APR-${suffix}`,
        requestedBy: owner.id,
        chain: [{ approverId: otherOwner.id }],
      });
      const saved = await saveApprovalRequest(org.id, req);

      // same requestId saved under the OTHER org is a distinct row
      const otherSaved = await saveApprovalRequest(otherOrg.id, req);
      expect(otherSaved.id).not.toBe(saved.id);

      // reads are org-scoped: same requestId resolves per org
      expect((await getApprovalRequest(org.id, req.requestId))?.requestId).toBe(
        req.requestId,
      );
      const [orgRow] = await db
        .select({ organizationId: approvalRequests.organizationId })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, otherSaved.id));
      expect(orgRow.organizationId).toBe(otherOrg.id);

      // cross-org row-id lookup is NotFound, not a silent leak
      await expect(
        getApprovalRequestByRowId(otherOrg.id, saved.id),
      ).rejects.toThrow(ApprovalNotFoundError);
      // correct org resolves fine
      expect(
        (await getApprovalRequestByRowId(org.id, saved.id)).requestId,
      ).toBe(req.requestId);

      // requireOrgRole UUID contract: WorkOS-shaped IDs fail loudly
      await expect(
        (async () => {
          const { requireOrgRole } = await import("@/lib/org-scope");
          await requireOrgRole("user_01HXYZ", org.id, "member");
        })(),
      ).rejects.toThrow(UUIDContractError);
      await expect(
        (async () => {
          const { requireOrgRole } = await import("@/lib/org-scope");
          await requireOrgRole(owner.id, "org_01HXYZ", "member");
        })(),
      ).rejects.toThrow(UUIDContractError);
      // valid UUIDs still pass through the normal membership path
      await expect(
        (async () => {
          const { requireOrgRole } = await import("@/lib/org-scope");
          return requireOrgRole(owner.id, org.id, "owner");
        })(),
      ).resolves.toMatchObject({ role: "owner" });
    },
  );

  itDb(
    "atomicity + not-found + uniqueness: createOrg rollback, email unique, listMembers guard, updateOrg/updateUser NotFound",
    async () => {
      // createOrg atomicity: a bogus owner id must roll back the org insert,
      // so the slug stays free for a retry instead of being stuck ownerless
      const deadOwnerId = "11111111-1111-1111-1111-111111111111";
      await expect(
        createOrg(
          { name: "Orphan Org", slug: `it-orphan-${suffix}` },
          deadOwnerId,
        ),
      ).rejects.toThrow();
      expect(await getOrgBySlug(`it-orphan-${suffix}`)).toBeNull();

      // email uniqueness (migration 0004): duplicate email insert is rejected
      const email = `it-dup-${suffix}@test.id`;
      const first = await createUser({
        workosUserId: `it-dup-a-${suffix}`,
        email,
      });
      trackUser(first.id);
      await expect(
        createUser({ workosUserId: `it-dup-b-${suffix}`, email }),
      ).rejects.toThrow();

      // updateUser NotFound: missing id throws instead of returning undefined
      await expect(
        updateUser("22222222-2222-2222-2222-222222222222", { name: "x" }),
      ).rejects.toThrow(NotFoundError);

      // updateOrg missing id: the actor guard fires first — a missing org
      // has no membership row, so NO_MEMBERSHIP precedes the row-level
      // NotFoundError (which remains as defense-in-depth for the
      // deleted-between-guard-and-update race).
      await expect(
        updateOrg(first.id, "33333333-3333-4333-8333-333333333333", {
          name: "x",
        }),
      ).rejects.toThrow(OrgScopeError);

      // updateOrg actor guard: non-member caller cannot rename another tenant
      // (cubic P1 org-repo:36). outsider has no membership in any org here.
      const outsider = await createUser({
        workosUserId: `it-uo-${suffix}`,
        email: `it-uo-${suffix}@test.id`,
      });
      trackUser(outsider.id);
      await expect(
        updateOrg(outsider.id, first.id, { name: "hijack" }),
      ).rejects.toThrow(OrgScopeError);

      // listMembers: non-member cannot enumerate member PII
      const owner = await createUser({
        workosUserId: `it-lm-owner-${suffix}`,
        email: `it-lm-owner-${suffix}@test.id`,
      });
      trackUser(owner.id);
      const org = await createOrg(
        { name: "LM Org", slug: `it-lm-${suffix}` },
        owner.id,
      );
      createdOrgIds.push(org.id);
      // A UUID that fails the v4 shape check trips UUIDContractError before
      // membership is even queried; a well-formed non-member gets OrgScopeError.
      await expect(
        listMembers("99999999-9999-4999-8999-999999999999", org.id),
      ).rejects.toThrow(OrgScopeError);
      await expect(listMembers("not-a-uuid", org.id)).rejects.toThrow(
        UUIDContractError,
      );
      const members = await listMembers(owner.id, org.id);
      expect(members).toHaveLength(1);

      // last-owner demotion is still blocked inside the transactional path
      await expect(
        updateMemberRole(owner.id, org.id, owner.id, "member"),
      ).rejects.toThrow(LastOwnerError);
    },
  );

  itDb(
    "last-owner guard is concurrency-safe: only one of two parallel demotions wins",
    async () => {
      const ownerA = await createUser({
        workosUserId: `it-race-a-${suffix}`,
        email: `it-race-a-${suffix}@test.id`,
      });
      trackUser(ownerA.id);
      const ownerB = await createUser({
        workosUserId: `it-race-b-${suffix}`,
        email: `it-race-b-${suffix}@test.id`,
      });
      trackUser(ownerB.id);
      const org = await createOrg(
        { name: "Race Org", slug: `it-race-${suffix}` },
        ownerA.id,
      );
      createdOrgIds.push(org.id);
      await addMember(ownerA.id, org.id, ownerB.id, "owner");
      const ownersBefore = await db
        .select()
        .from(orgMemberships)
        .where(
          and(
            eq(orgMemberships.orgId, org.id),
            eq(orgMemberships.role, "owner"),
          ),
        );
      expect(ownersBefore).toHaveLength(2);

      // Two owners demote each other simultaneously. FOR UPDATE row locks
      // serialize guardLastOwner: exactly one demotion succeeds, the org is
      // never left with zero owners.
      const results = await Promise.allSettled([
        updateMemberRole(ownerA.id, org.id, ownerB.id, "member"),
        updateMemberRole(ownerB.id, org.id, ownerA.id, "member"),
      ]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      expect(fulfilled).toHaveLength(1);

      const remainingOwners = await db
        .select({ userId: orgMemberships.userId })
        .from(orgMemberships)
        .where(
          and(
            eq(orgMemberships.orgId, org.id),
            eq(orgMemberships.role, "owner"),
          ),
        );
      expect(remainingOwners).toHaveLength(1);
    },
  );

  itDb(
    "removeMember blocks offboarding a member referenced in review_assignments (H9)",
    async () => {
      const owner = await createUser({
        workosUserId: `it-h9-owner-${suffix}`,
        email: `it-h9-owner-${suffix}@test.id`,
      });
      trackUser(owner.id);
      const reviewer = await createUser({
        workosUserId: `it-h9-rev-${suffix}`,
        email: `it-h9-rev-${suffix}@test.id`,
      });
      trackUser(reviewer.id);
      const reviewee = await createUser({
        workosUserId: `it-h9-ee-${suffix}`,
        email: `it-h9-ee-${suffix}@test.id`,
      });
      trackUser(reviewee.id);

      const org = await createOrg(
        { name: "H9 Org", slug: `it-h9-${suffix}` },
        owner.id,
      );
      createdOrgIds.push(org.id);
      await addMember(owner.id, org.id, reviewer.id, "member");
      await addMember(owner.id, org.id, reviewee.id, "member");

      const [form] = await db
        .insert(reviewForms)
        .values({
          orgId: org.id,
          title: "Form H9",
          slug: `h9-form-${suffix}`,
          status: "active",
          fields: [],
        })
        .returning();
      const [period] = await db
        .insert(reviewPeriods)
        .values({
          orgId: org.id,
          formId: form.id,
          title: "Q4 H9",
          status: "open",
        })
        .returning();
      const [assignment] = await db
        .insert(reviewAssignments)
        .values({
          orgId: org.id,
          periodId: period.id,
          reviewerUserId: reviewer.id,
          revieweeUserId: reviewee.id,
          relation: "peer",
        })
        .returning();

      // H5: removeMember soft-revokes membership via `revokedAt` so offboarded
      // members immediately lose org access while review_assignments FK stays intact.
      await removeMember(owner.id, org.id, reviewer.id);
      await removeMember(owner.id, org.id, reviewee.id);

      await expect(
        requireOrgRole(reviewer.id, org.id, "member"),
      ).rejects.toThrow(OrgScopeError);
      await expect(
        requireOrgRole(reviewee.id, org.id, "member"),
      ).rejects.toThrow(OrgScopeError);

      // Direct hard delete of org_memberships still blocked by ON DELETE RESTRICT (H9).
      await expect(
        db
          .delete(orgMemberships)
          .where(
            and(
              eq(orgMemberships.orgId, org.id),
              eq(orgMemberships.userId, reviewer.id),
            ),
          ),
      ).rejects.toThrow();

      // Bukti penilaian tetap utuh.
      const [stillThere] = await db
        .select({ id: reviewAssignments.id })
        .from(reviewAssignments)
        .where(eq(reviewAssignments.id, assignment.id))
        .limit(1);
      expect(stillThere?.id).toBe(assignment.id);
    },
  );

  itDb(
    "H4 + H6 + M1: org invitations enforce owner-invite protection, backfill null currentOrgId on accept, and avoid AB-BA deadlock on concurrent accept vs revoke",
    async () => {
      const {
        acceptOrgInvitation,
        createOrgInvitation,
        declineOrgInvitation,
        revokeOrgInvitation,
      } = await import("./invitation-repo");

      const owner = await createUser({
        workosUserId: `it-inv-owner-${suffix}`,
        email: `it-inv-owner-${suffix}@test.id`,
      });
      const admin = await createUser({
        workosUserId: `it-inv-admin-${suffix}`,
        email: `it-inv-admin-${suffix}@test.id`,
      });
      const invitee1 = await createUser({
        workosUserId: `it-inv-u1-${suffix}`,
        email: `IT-INV-U1-${suffix}@test.id`,
      });
      const invitee2 = await createUser({
        workosUserId: `it-inv-u2-${suffix}`,
        email: `it-inv-u2-${suffix}@test.id`,
      });
      trackUser(owner.id);
      trackUser(admin.id);
      trackUser(invitee1.id);
      trackUser(invitee2.id);

      const org = await createOrg(
        { name: "Invite Guard Org", slug: `it-inv-${suffix}` },
        owner.id,
      );
      createdOrgIds.push(org.id);
      await addMember(owner.id, org.id, admin.id, "admin");

      // Owner creates an "owner" invite; plain admin must NOT overwrite/downgrade it.
      const ownerInvite = await createOrgInvitation(
        owner.id,
        org.id,
        invitee1.email.toLowerCase(),
        "owner",
      );
      await expect(
        createOrgInvitation(admin.id, org.id, invitee1.email, "member"),
      ).rejects.toThrow(OrgScopeError);

      // Invitee1 with null currentOrgId accepts -> membership created + currentOrgId backfilled.
      const accepted = await acceptOrgInvitation(invitee1.id, ownerInvite.id);
      expect(accepted).toEqual({ orgId: org.id, role: "owner" });
      const [u1After] = await db
        .select({ currentOrgId: users.currentOrgId })
        .from(users)
        .where(eq(users.id, invitee1.id))
        .limit(1);
      expect(u1After?.currentOrgId).toBe(org.id);

      // Concurrent accept vs revoke must serialize cleanly without 40P01 deadlock.
      const raceInvite = await createOrgInvitation(
        owner.id,
        org.id,
        invitee2.email,
        "member",
      );
      const settled = await Promise.allSettled([
        acceptOrgInvitation(invitee2.id, raceInvite.id),
        revokeOrgInvitation(owner.id, org.id, raceInvite.id),
      ]);
      const fulfilled = settled.filter((r) => r.status === "fulfilled");
      const rejected = settled.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected",
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(NotFoundError);

      // Repo-level UUID validation on invitationId (rejects before DB 22P02).
      await expect(
        revokeOrgInvitation(owner.id, org.id, "not-a-uuid"),
      ).rejects.toThrow(ValidationError);
      await expect(
        acceptOrgInvitation(invitee2.id, "not-a-uuid"),
      ).rejects.toThrow(ValidationError);
      await expect(
        declineOrgInvitation(invitee2.id, "not-a-uuid"),
      ).rejects.toThrow(ValidationError);

      // Concurrent decline vs revoke must serialize cleanly via per-org advisory
      // lock without 40P01 AB-BA deadlock.
      const invitee3 = await createUser({
        workosUserId: `it-inv-u3-${suffix}`,
        email: `it-inv-u3-${suffix}@test.id`,
      });
      trackUser(invitee3.id);
      const declineRaceInvite = await createOrgInvitation(
        owner.id,
        org.id,
        invitee3.email,
        "member",
      );
      // Unrelated user cannot decline another recipient's invitation.
      await expect(
        declineOrgInvitation(invitee1.id, declineRaceInvite.id),
      ).rejects.toThrow(NotFoundError);
      const declineSettled = await Promise.allSettled([
        declineOrgInvitation(invitee3.id, declineRaceInvite.id),
        revokeOrgInvitation(owner.id, org.id, declineRaceInvite.id),
      ]);
      const declineFulfilled = declineSettled.filter(
        (r) => r.status === "fulfilled",
      );
      const declineRejected = declineSettled.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected",
      );
      expect(declineFulfilled).toHaveLength(1);
      expect(declineRejected).toHaveLength(1);
      expect(declineRejected[0].reason).toBeInstanceOf(NotFoundError);

      // acceptOrgInvitation recovers a user whose currentOrgId is non-null but
      // points to a revoked membership or an org they no longer belong to, while
      // preserving currentOrgId when it already points to an active membership.
      const secondOrg = await createOrg(
        { name: "Invite Recovery Org", slug: `it-inv-rec-${suffix}` },
        owner.id,
      );
      createdOrgIds.push(secondOrg.id);
      const thirdOrg = await createOrg(
        { name: "Invite Active Org", slug: `it-inv-act-${suffix}` },
        owner.id,
      );
      createdOrgIds.push(thirdOrg.id);

      // Case A: stale currentOrgId pointing to a soft-revoked membership.
      const revokedUser = await createUser({
        workosUserId: `it-inv-revoked-${suffix}`,
        email: `it-inv-revoked-${suffix}@test.id`,
      });
      trackUser(revokedUser.id);
      await addMember(owner.id, org.id, revokedUser.id, "member");
      await db
        .update(orgMemberships)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(orgMemberships.orgId, org.id),
            eq(orgMemberships.userId, revokedUser.id),
          ),
        );
      await db
        .update(users)
        .set({ currentOrgId: org.id })
        .where(eq(users.id, revokedUser.id));

      const recInvite = await createOrgInvitation(
        owner.id,
        secondOrg.id,
        revokedUser.email,
        "member",
      );
      await acceptOrgInvitation(revokedUser.id, recInvite.id);
      const [revokedAfter] = await db
        .select({ currentOrgId: users.currentOrgId })
        .from(users)
        .where(eq(users.id, revokedUser.id))
        .limit(1);
      expect(revokedAfter?.currentOrgId).toBe(secondOrg.id);

      // Case B: stale currentOrgId pointing to an org with no membership row.
      const nonMemberUser = await createUser({
        workosUserId: `it-inv-nomem-${suffix}`,
        email: `it-inv-nomem-${suffix}@test.id`,
      });
      trackUser(nonMemberUser.id);
      await db
        .update(users)
        .set({ currentOrgId: org.id })
        .where(eq(users.id, nonMemberUser.id));

      const nonMemInvite = await createOrgInvitation(
        owner.id,
        secondOrg.id,
        nonMemberUser.email,
        "member",
      );
      await acceptOrgInvitation(nonMemberUser.id, nonMemInvite.id);
      const [nonMemAfter] = await db
        .select({ currentOrgId: users.currentOrgId })
        .from(users)
        .where(eq(users.id, nonMemberUser.id))
        .limit(1);
      expect(nonMemAfter?.currentOrgId).toBe(secondOrg.id);

      // Case C: active currentOrgId is preserved when accepting another org's invite.
      const preserveInvite = await createOrgInvitation(
        owner.id,
        thirdOrg.id,
        revokedUser.email,
        "member",
      );
      await acceptOrgInvitation(revokedUser.id, preserveInvite.id);
      const [preservedAfter] = await db
        .select({ currentOrgId: users.currentOrgId })
        .from(users)
        .where(eq(users.id, revokedUser.id))
        .limit(1);
      expect(preservedAfter?.currentOrgId).toBe(secondOrg.id);

      // Case D: concurrent acceptOrgInvitation(secondOrg) vs removeMember(org)
      // when currentOrgId points to org must never strand currentOrgId as null.
      for (const order of ["accept-first", "remove-first"] as const) {
        const raceUser = await createUser({
          workosUserId: `it-inv-cr-${order}-${suffix}`,
          email: `it-inv-cr-${order}-${suffix}@test.id`,
          currentOrgId: org.id,
        });
        trackUser(raceUser.id);
        await addMember(owner.id, org.id, raceUser.id, "member");
        const raceSecondInvite = await createOrgInvitation(
          owner.id,
          secondOrg.id,
          raceUser.email,
          "member",
        );
        const tasks =
          order === "accept-first"
            ? [
                acceptOrgInvitation(raceUser.id, raceSecondInvite.id),
                removeMember(owner.id, org.id, raceUser.id),
              ]
            : [
                removeMember(owner.id, org.id, raceUser.id),
                acceptOrgInvitation(raceUser.id, raceSecondInvite.id),
              ];
        const raceOutcome = await Promise.allSettled(tasks);
        expect(raceOutcome.every((r) => r.status === "fulfilled")).toBe(true);
        const [raceAfter] = await db
          .select({ currentOrgId: users.currentOrgId })
          .from(users)
          .where(eq(users.id, raceUser.id))
          .limit(1);
        expect(raceAfter?.currentOrgId).toBe(secondOrg.id);
      }

      // Case E: concurrent removeMember(org) vs removeMember(secondOrg) must
      // clear currentOrgId to null (never leave it dangling on a removed org).
      const doubleRemoveUser = await createUser({
        workosUserId: `it-inv-dblrm-${suffix}`,
        email: `it-inv-dblrm-${suffix}@test.id`,
        currentOrgId: org.id,
      });
      trackUser(doubleRemoveUser.id);
      await addMember(owner.id, org.id, doubleRemoveUser.id, "member");
      await addMember(owner.id, secondOrg.id, doubleRemoveUser.id, "member");
      const dblOutcome = await Promise.allSettled([
        removeMember(owner.id, org.id, doubleRemoveUser.id),
        removeMember(owner.id, secondOrg.id, doubleRemoveUser.id),
      ]);
      expect(dblOutcome.every((r) => r.status === "fulfilled")).toBe(true);
      const [dblAfter] = await db
        .select({ currentOrgId: users.currentOrgId })
        .from(users)
        .where(eq(users.id, doubleRemoveUser.id))
        .limit(1);
      expect(dblAfter?.currentOrgId).toBeNull();

      // Case F: concurrent declineOrgInvitation vs createOrgInvitation (re-invite)
      // serializes via per-org advisory lock without 40P01 deadlock.
      const reinviteUser = await createUser({
        workosUserId: `it-inv-reinv-${suffix}`,
        email: `it-inv-reinv-${suffix}@test.id`,
      });
      trackUser(reinviteUser.id);
      const reinviteInitial = await createOrgInvitation(
        owner.id,
        org.id,
        reinviteUser.email,
        "member",
      );
      const reinviteOutcome = await Promise.allSettled([
        declineOrgInvitation(reinviteUser.id, reinviteInitial.id),
        createOrgInvitation(owner.id, org.id, reinviteUser.email, "admin"),
      ]);
      expect(reinviteOutcome.every((r) => r.status === "fulfilled")).toBe(true);
    },
  );
});
