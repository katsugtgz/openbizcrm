import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrgScopeError } from "@/lib/org-scope";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  getUserByEmail: vi.fn(),
  getMembership: vi.fn(),
  addMember: vi.fn(),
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
vi.mock("@/lib/repos/user-repo", () => ({
  getUserByEmail: mocks.getUserByEmail,
}));
vi.mock("@/lib/repos/member-repo", () => ({
  getMembership: mocks.getMembership,
  addMember: mocks.addMember,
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

import { addMemberByEmailAction } from "./actions";

const ACTOR_UUID = "11111111-1111-4111-8111-111111111111";
const ORG_UUID = "22222222-2222-4222-8222-222222222222";
const TARGET_UUID = "33333333-3333-4333-8333-333333333333";

function makeAddMemberForm(email: string, role = "member"): FormData {
  const fd = new FormData();
  fd.set("email", email);
  fd.set("role", role);
  return fd;
}

describe("addMemberByEmailAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({
      id: "seed-member-1",
      email: "member@contoh.co.id",
      sessionId: "sess-1",
    });
    mocks.resolveSessionIds.mockResolvedValue({
      userId: ACTOR_UUID,
      orgId: ORG_UUID,
    });
    mocks.requireOrgRole.mockResolvedValue({ role: "admin" });
    mocks.getUserByEmail.mockResolvedValue({
      id: TARGET_UUID,
      email: "target@contoh.co.id",
    });
    mocks.getMembership.mockResolvedValue(null);
    mocks.addMember.mockResolvedValue({
      id: "mem-1",
      orgId: ORG_UUID,
      userId: TARGET_UUID,
      role: "member",
    });
    mocks.recordAudit.mockResolvedValue(undefined);
  });

  it("menolak member SEBELUM memanggil getUserByEmail atau getMembership (mencegah enumerasi email)", async () => {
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
    expect(mocks.getUserByEmail).not.toHaveBeenCalled();
    expect(mocks.getMembership).not.toHaveBeenCalled();
    expect(mocks.addMember).not.toHaveBeenCalled();
  });

  it("mewajibkan peran owner saat menambahkan anggota dengan peran owner sebelum lookup", async () => {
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
    expect(mocks.getUserByEmail).not.toHaveBeenCalled();
    expect(mocks.getMembership).not.toHaveBeenCalled();
  });

  it("memetakan race PG 23505 pada addMember menjadi pesan ValidationError yang ramah", async () => {
    mocks.addMember.mockRejectedValueOnce({ code: "23505" });

    const res = await addMemberByEmailAction(
      makeAddMemberForm("target@contoh.co.id", "member"),
    );

    expect(res).toEqual({
      ok: false,
      error: "Pengguna sudah terdaftar sebagai anggota organisasi ini.",
    });
  });

  it("berhasil menambahkan anggota setelah otorisasi dan mencatat audit", async () => {
    const res = await addMemberByEmailAction(
      makeAddMemberForm("target@contoh.co.id", "admin"),
    );

    expect(res).toEqual({
      ok: true,
      message: "target@contoh.co.id ditambahkan sebagai admin.",
    });
    expect(mocks.requireOrgRole).toHaveBeenCalledWith(
      ACTOR_UUID,
      ORG_UUID,
      "admin",
    );
    expect(mocks.addMember).toHaveBeenCalledWith(
      ACTOR_UUID,
      ORG_UUID,
      TARGET_UUID,
      "admin",
    );
    expect(mocks.recordAudit).toHaveBeenCalledWith({
      orgId: ORG_UUID,
      userId: ACTOR_UUID,
      action: "org.member.add",
      entity: "org_membership",
      entityId: TARGET_UUID,
      metadata: { email: "target@contoh.co.id", role: "admin" },
    });
  });
});
