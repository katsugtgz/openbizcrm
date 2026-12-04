import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrgScopeError } from "@/lib/org-scope";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  getUserByWorkosId: vi.fn(),
  requireOrgRole: vi.fn(),
  createOrgInvitation: vi.fn(),
  revokeOrgInvitation: vi.fn(),
  acceptOrgInvitation: vi.fn(),
  declineOrgInvitation: vi.fn(),
  removeMember: vi.fn(),
  updateMemberRole: vi.fn(),
  recordAudit: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));
vi.mock("@/lib/auth", () => ({
  session: { getSession: mocks.getSession },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: mocks.resolveSessionIds,
}));
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: mocks.requireOrgRole,
}));
vi.mock("@/lib/repos/invitation-repo", () => ({
  createOrgInvitation: mocks.createOrgInvitation,
  revokeOrgInvitation: mocks.revokeOrgInvitation,
  acceptOrgInvitation: mocks.acceptOrgInvitation,
  declineOrgInvitation: mocks.declineOrgInvitation,
}));
vi.mock("@/lib/repos/member-repo", () => ({
  removeMember: mocks.removeMember,
  updateMemberRole: mocks.updateMemberRole,
}));
vi.mock("@/lib/repos/branch-repo", () => ({
  createBranch: vi.fn(),
}));
vi.mock("@/lib/repos/org-repo", () => ({
  updateOrg: vi.fn(),
  setOrgWaNotifyEnabled: vi.fn(),
}));
vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: mocks.recordAudit,
}));
vi.mock("@/lib/repos/user-repo", () => ({
  getUserByWorkosId: mocks.getUserByWorkosId,
}));

import {
  acceptInvitationAction,
  addMemberByEmailAction,
  declineInvitationAction,
  revokeInvitationAction,
} from "./actions";

const ACTOR_UUID = "11111111-1111-4111-8111-111111111111";
const ORG_UUID = "22222222-2222-4222-8222-222222222222";
const INVITE_UUID = "33333333-3333-4333-8333-333333333333";

function makeAddMemberForm(email: string, role = "member"): FormData {
  const fd = new FormData();
  fd.set("email", email);
  fd.set("role", role);
  return fd;
}

describe("addMemberByEmailAction (H4 consent-based invitation)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({
      id: "seed-admin-1",
      email: "admin@contoh.co.id",
      sessionId: "sess-1",
    });
    mocks.resolveSessionIds.mockResolvedValue({
      userId: ACTOR_UUID,
      orgId: ORG_UUID,
    });
    mocks.requireOrgRole.mockResolvedValue({ role: "admin" });
    mocks.createOrgInvitation.mockResolvedValue({
      id: INVITE_UUID,
      email: "target@contoh.co.id",
      role: "member",
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
    });
    mocks.recordAudit.mockResolvedValue(undefined);
  });

  it("menolak member SEBELUM memanggil createOrgInvitation (mencegah enumerasi)", async () => {
    mocks.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("INSUFFICIENT_ROLE", "Peran admin dibutuhkan."),
    );

    const res = await addMemberByEmailAction(
      makeAddMemberForm("target@contoh.co.id", "member"),
    );

    expect(res).toEqual({ ok: false, error: "Akses ditolak." });
    expect(mocks.requireOrgRole).toHaveBeenCalledWith(
      ACTOR_UUID,
      ORG_UUID,
      "admin",
    );
    expect(mocks.createOrgInvitation).not.toHaveBeenCalled();
  });

  it("mewajibkan peran owner saat mengundang peran owner sebelum lookup", async () => {
    mocks.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("INSUFFICIENT_ROLE", "Peran owner dibutuhkan."),
    );

    const res = await addMemberByEmailAction(
      makeAddMemberForm("target@contoh.co.id", "owner"),
    );

    expect(res).toEqual({ ok: false, error: "Akses ditolak." });
    expect(mocks.requireOrgRole).toHaveBeenCalledWith(
      ACTOR_UUID,
      ORG_UUID,
      "owner",
    );
    expect(mocks.createOrgInvitation).not.toHaveBeenCalled();
  });

  it("memetakan race PG 23505 pada createOrgInvitation menjadi pesan ValidationError yang ramah", async () => {
    mocks.createOrgInvitation.mockRejectedValueOnce({ code: "23505" });

    const res = await addMemberByEmailAction(
      makeAddMemberForm("target@contoh.co.id", "member"),
    );

    expect(res).toEqual({
      ok: false,
      error: "Undangan aktif untuk email tersebut sudah ada.",
    });
  });

  it("mengirim undangan tanpa membocorkan status akun lintas-tenant dan menormalisasi email (H4 + M3)", async () => {
    const res = await addMemberByEmailAction(
      makeAddMemberForm("Target@Contoh.CO.ID", "admin"),
    );

    expect(res).toEqual({
      ok: true,
      message:
        "Undangan untuk target@contoh.co.id (admin) dikirim. Penerima perlu menyetujui undangan untuk bergabung.",
    });
    expect(mocks.requireOrgRole).toHaveBeenCalledWith(
      ACTOR_UUID,
      ORG_UUID,
      "admin",
    );
    expect(mocks.createOrgInvitation).toHaveBeenCalledWith(
      ACTOR_UUID,
      ORG_UUID,
      "target@contoh.co.id",
      "admin",
    );
  });
});

function makeInviteForm(invitationId: string): FormData {
  const fd = new FormData();
  fd.set("invitationId", invitationId);
  return fd;
}

describe("invitation actions UUID validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({
      id: "seed-admin-1",
      email: "admin@contoh.co.id",
      sessionId: "sess-1",
    });
    mocks.resolveSessionIds.mockResolvedValue({
      userId: ACTOR_UUID,
      orgId: ORG_UUID,
    });
    mocks.getUserByWorkosId.mockResolvedValue({ id: ACTOR_UUID });
    mocks.revokeOrgInvitation.mockResolvedValue(undefined);
    mocks.acceptOrgInvitation.mockResolvedValue({
      orgId: ORG_UUID,
      role: "member",
    });
    mocks.declineOrgInvitation.mockResolvedValue(undefined);
  });

  it("rejects malformed invitationId on revoke, accept, and decline before hitting repos", async () => {
    expect(await revokeInvitationAction(makeInviteForm("not-a-uuid"))).toEqual({
      ok: false,
      error: "ID undangan tidak valid.",
    });
    expect(await acceptInvitationAction(makeInviteForm("not-a-uuid"))).toEqual({
      ok: false,
      error: "ID undangan tidak valid.",
    });
    expect(await declineInvitationAction(makeInviteForm("not-a-uuid"))).toEqual(
      { ok: false, error: "ID undangan tidak valid." },
    );

    expect(mocks.revokeOrgInvitation).not.toHaveBeenCalled();
    expect(mocks.acceptOrgInvitation).not.toHaveBeenCalled();
    expect(mocks.declineOrgInvitation).not.toHaveBeenCalled();
  });

  it("accepts valid UUID invitationId on revoke, accept, and decline", async () => {
    const validZeroUuid = "00000000-0000-0000-0000-000000000001";
    expect(await revokeInvitationAction(makeInviteForm(validZeroUuid))).toEqual(
      { ok: true, message: "Undangan dibatalkan." },
    );
    expect(await acceptInvitationAction(makeInviteForm(validZeroUuid))).toEqual(
      {
        ok: true,
        message:
          "Undangan diterima. Organisasi kini tersedia di pemilih organisasi.",
      },
    );
    expect(
      await declineInvitationAction(makeInviteForm(validZeroUuid)),
    ).toEqual({ ok: true, message: "Undangan ditolak." });

    expect(mocks.revokeOrgInvitation).toHaveBeenCalledWith(
      ACTOR_UUID,
      ORG_UUID,
      validZeroUuid,
    );
    expect(mocks.acceptOrgInvitation).toHaveBeenCalledWith(
      ACTOR_UUID,
      validZeroUuid,
    );
    expect(mocks.declineOrgInvitation).toHaveBeenCalledWith(
      ACTOR_UUID,
      validZeroUuid,
    );
  });
});
