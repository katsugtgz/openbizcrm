import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrgScopeError } from "@/lib/org-scope";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getUserByWorkosId: vi.fn(),
  updateUser: vi.fn(),
  requireOrgRole: vi.fn(),
  recordAudit: vi.fn(),
  setCookie: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ set: mocks.setCookie }),
}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));
vi.mock("@/lib/auth", () => ({
  session: { getSession: mocks.getSession },
}));
vi.mock("@/lib/repos/user-repo", () => ({
  getUserByWorkosId: mocks.getUserByWorkosId,
  updateUser: mocks.updateUser,
}));
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: mocks.requireOrgRole,
}));
vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: mocks.recordAudit,
}));

import { switchOrgAction } from "./switch-org";

const USER_UUID = "11111111-1111-4111-8111-111111111111";
const ORG2_UUID = "22222222-2222-4222-8222-222222222222";

function makeForm(orgId: string): FormData {
  const fd = new FormData();
  fd.set("orgId", orgId);
  return fd;
}

describe("switchOrgAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({
      id: "seed-owner-1",
      email: "owner@contoh.co.id",
      sessionId: "sess-1",
    });
    mocks.getUserByWorkosId.mockResolvedValue({
      id: USER_UUID,
      workosUserId: "seed-owner-1",
      email: "owner@contoh.co.id",
      currentOrgId: "33333333-3333-4333-8333-333333333333",
    });
    mocks.requireOrgRole.mockResolvedValue({ role: "admin" });
    mocks.updateUser.mockResolvedValue({});
    mocks.recordAudit.mockResolvedValue(undefined);
  });

  it("menolak bila sesi tidak ada", async () => {
    mocks.getSession.mockResolvedValueOnce(null);
    const res = await switchOrgAction(makeForm(ORG2_UUID));
    expect(res).toEqual({
      ok: false,
      error: "Sesi tidak ditemukan. Silakan masuk kembali.",
    });
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  it("menolak ID organisasi non-UUID sebelum query DB", async () => {
    const res = await switchOrgAction(makeForm("org_bukan_uuid"));
    expect(res).toEqual({ ok: false, error: "ID organisasi tidak valid." });
    expect(mocks.requireOrgRole).not.toHaveBeenCalled();
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  it("menolak pindah ke organisasi di mana pengguna bukan anggota", async () => {
    mocks.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("NO_MEMBERSHIP", "Anda bukan anggota organisasi ini."),
    );
    const res = await switchOrgAction(makeForm(ORG2_UUID));
    expect(res).toEqual({ ok: false, error: "Akses ditolak." });
    expect(mocks.updateUser).not.toHaveBeenCalled();
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  it("memperbarui currentOrgId, cookie ob_active_org, audit org.switch, dan revalidate layout", async () => {
    const res = await switchOrgAction(makeForm(ORG2_UUID));
    expect(res).toEqual({ ok: true, orgId: ORG2_UUID });
    expect(mocks.requireOrgRole).toHaveBeenCalledWith(
      USER_UUID,
      ORG2_UUID,
      "member",
    );
    expect(mocks.updateUser).toHaveBeenCalledWith(USER_UUID, {
      currentOrgId: ORG2_UUID,
    });
    expect(mocks.setCookie).toHaveBeenCalledWith(
      "ob_active_org",
      ORG2_UUID,
      expect.objectContaining({
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      }),
    );
    expect(mocks.recordAudit).toHaveBeenCalledWith({
      orgId: ORG2_UUID,
      userId: USER_UUID,
      action: "org.switch",
      entity: "organization",
      entityId: ORG2_UUID,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/", "layout");
  });
});
