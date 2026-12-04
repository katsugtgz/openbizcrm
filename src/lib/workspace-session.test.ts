import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrgScopeError } from "@/lib/org-scope";

const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT;${url}`);
  },
}));
vi.mock("@/lib/auth", () => ({
  session: { getSession: wire.getSession },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: wire.resolveSessionIds,
}));
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: wire.requireOrgRole,
}));

import {
  getOptionalWorkspaceSession,
  requireWorkspaceSession,
  resolveApiWorkspaceSession,
} from "./workspace-session";

const USER = {
  id: "user_workos_1",
  email: "budi@contoh.co.id",
  sessionId: "sess-1",
  organizationId: "org_workos_1",
};
const SELF = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  wire.getSession.mockResolvedValue(USER);
  wire.resolveSessionIds.mockResolvedValue({
    userId: SELF,
    orgId: ORG,
    role: "admin",
  });
});

describe("requireWorkspaceSession", () => {
  it("redirects unauthenticated user to /login and missing org to /dashboard", async () => {
    wire.getSession.mockResolvedValueOnce(null);
    await expect(requireWorkspaceSession()).rejects.toThrow(
      "NEXT_REDIRECT;/login",
    );
    expect(wire.resolveSessionIds).not.toHaveBeenCalled();

    wire.resolveSessionIds.mockResolvedValueOnce(null);
    await expect(requireWorkspaceSession()).rejects.toThrow(
      "NEXT_REDIRECT;/dashboard",
    );
  });

  it("returns user, userId, orgId, and role with ZERO extra requireOrgRole query when ids carry role", async () => {
    await expect(requireWorkspaceSession("admin")).resolves.toEqual({
      user: USER,
      userId: SELF,
      orgId: ORG,
      role: "admin",
    });
    expect(wire.requireOrgRole).not.toHaveBeenCalled();
  });

  it("checks minRole in memory and throws OrgScopeError INSUFFICIENT_ROLE without DB call", async () => {
    wire.resolveSessionIds.mockResolvedValueOnce({
      userId: SELF,
      orgId: ORG,
      role: "member",
    });

    await expect(requireWorkspaceSession("admin")).rejects.toMatchObject({
      name: "OrgScopeError",
      code: "INSUFFICIENT_ROLE",
    });
    expect(wire.requireOrgRole).not.toHaveBeenCalled();
  });

  it("supports legacy test mocks omitting role: skips DB when no minRole, falls back to requireOrgRole when minRole is given", async () => {
    wire.resolveSessionIds.mockResolvedValueOnce({ userId: SELF, orgId: ORG });
    await expect(requireWorkspaceSession()).resolves.toEqual({
      user: USER,
      userId: SELF,
      orgId: ORG,
      role: "member",
    });
    expect(wire.requireOrgRole).not.toHaveBeenCalled();

    wire.resolveSessionIds.mockResolvedValueOnce({ userId: SELF, orgId: ORG });
    wire.requireOrgRole.mockResolvedValueOnce({ role: "owner" });
    await expect(requireWorkspaceSession("admin")).resolves.toEqual({
      user: USER,
      userId: SELF,
      orgId: ORG,
      role: "owner",
    });
    expect(wire.requireOrgRole).toHaveBeenCalledExactlyOnceWith(
      SELF,
      ORG,
      "admin",
    );
  });
});

describe("resolveApiWorkspaceSession", () => {
  it("returns 401 Response when signed out and 403 Response when org is unresolvable or role is insufficient", async () => {
    wire.getSession.mockResolvedValueOnce(null);
    const r401 = await resolveApiWorkspaceSession();
    expect(r401).toBeInstanceOf(Response);
    expect((r401 as Response).status).toBe(401);

    wire.resolveSessionIds.mockResolvedValueOnce(null);
    const r403Org = await resolveApiWorkspaceSession();
    expect(r403Org).toBeInstanceOf(Response);
    expect((r403Org as Response).status).toBe(403);

    wire.resolveSessionIds.mockResolvedValueOnce({
      userId: SELF,
      orgId: ORG,
      role: "member",
    });
    const r403Role = await resolveApiWorkspaceSession("admin");
    expect(r403Role).toBeInstanceOf(Response);
    expect((r403Role as Response).status).toBe(403);
    expect(wire.requireOrgRole).not.toHaveBeenCalled();
  });

  it("returns 403 Response when fallback requireOrgRole throws OrgScopeError", async () => {
    wire.resolveSessionIds.mockResolvedValueOnce({ userId: SELF, orgId: ORG });
    wire.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("INSUFFICIENT_ROLE", "Admin required"),
    );

    const res = await resolveApiWorkspaceSession("admin");
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(403);
  });

  it("returns workspace session object on success without extra DB role query", async () => {
    await expect(resolveApiWorkspaceSession("member")).resolves.toEqual({
      user: USER,
      userId: SELF,
      orgId: ORG,
      role: "admin",
    });
    expect(wire.requireOrgRole).not.toHaveBeenCalled();
  });
});

describe("getOptionalWorkspaceSession", () => {
  it("returns null on signed-out, missing org, or lookup errors", async () => {
    wire.getSession.mockResolvedValueOnce(null);
    await expect(getOptionalWorkspaceSession()).resolves.toBeNull();

    wire.getSession.mockRejectedValueOnce(new Error("cookie error"));
    await expect(getOptionalWorkspaceSession()).resolves.toBeNull();

    wire.resolveSessionIds.mockRejectedValueOnce(new Error("db down"));
    await expect(getOptionalWorkspaceSession()).resolves.toBeNull();

    wire.resolveSessionIds.mockResolvedValueOnce(null);
    await expect(getOptionalWorkspaceSession()).resolves.toBeNull();
  });

  it("returns workspace session when resolved", async () => {
    await expect(getOptionalWorkspaceSession()).resolves.toEqual({
      user: USER,
      userId: SELF,
      orgId: ORG,
      role: "admin",
    });
  });
});
