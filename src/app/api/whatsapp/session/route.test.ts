import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrgScopeError } from "@/lib/org-scope";
import { __resetRateLimits } from "@/app/api/_lib/guards";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  requireSession: vi.fn(),
  transitionWhatsappSession: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  session: { getSession: mocks.getSession },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: mocks.resolveSessionIds,
}));
vi.mock("@/lib/org-scope", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/org-scope")>("@/lib/org-scope");
  return {
    ...actual,
    requireOrgRole: mocks.requireOrgRole,
  };
});
vi.mock("@/lib/whatsapp/service", () => ({
  requireSession: mocks.requireSession,
  transitionWhatsappSession: mocks.transitionWhatsappSession,
}));

import { GET, POST } from "./route";

const NOW = new Date("2026-12-04T09:00:00.000Z");

describe("/api/whatsapp/session route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetRateLimits();
    delete process.env.WA_AUTH_DIR;
    delete process.env.WORKER_USER_ID;
    mocks.getSession.mockResolvedValue({ id: "w-1", email: "a@b.id" });
    mocks.resolveSessionIds.mockResolvedValue({
      userId: "u-1",
      orgId: "o-1",
    });
    mocks.requireOrgRole.mockResolvedValue({ role: "admin" });
  });

  it("GET returns 401 when unauthenticated and 403 for non-admin", async () => {
    mocks.getSession.mockResolvedValueOnce(null);
    expect((await GET()).status).toBe(401);

    mocks.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("INSUFFICIENT_ROLE", "Admin only"),
    );
    expect((await GET()).status).toBe(403);
  });

  it("GET returns session state and worker readiness without leaking secrets", async () => {
    mocks.requireSession.mockResolvedValueOnce({
      id: "s-1",
      orgId: "o-1",
      status: "qr",
      qrCode: "qr-payload-1",
      phone: null,
      updatedAt: NOW,
      createdAt: NOW,
    });
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({
      status: "qr",
      qrCode: "qr-payload-1",
      phone: null,
      updatedAt: NOW.toISOString(),
      workerConfigured: false,
    });
    expect(json.workerHint).toContain("WA_AUTH_DIR");
  });

  it("POST rejects cross-origin CSRF, invalid action, and handles request_qr & disconnect", async () => {
    const evilReq = new Request("https://app.example/api/whatsapp/session", {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: JSON.stringify({ action: "disconnect" }),
    });
    expect((await POST(evilReq)).status).toBe(403);

    const badActionReq = new Request(
      "https://app.example/api/whatsapp/session",
      {
        method: "POST",
        body: JSON.stringify({ action: "bogus" }),
      },
    );
    expect((await POST(badActionReq)).status).toBe(400);

    mocks.requireSession.mockResolvedValueOnce({
      id: "s-1",
      orgId: "o-1",
      status: "disconnected",
      qrCode: null,
      phone: null,
      updatedAt: NOW,
      createdAt: NOW,
    });
    mocks.transitionWhatsappSession.mockResolvedValueOnce({
      id: "s-1",
      orgId: "o-1",
      status: "qr",
      qrCode: null,
      phone: null,
      updatedAt: NOW,
      createdAt: NOW,
    });
    const qrReq = new Request("https://app.example/api/whatsapp/session", {
      method: "POST",
      body: JSON.stringify({ action: "request_qr" }),
    });
    const qrRes = await POST(qrReq);
    expect(qrRes.status).toBe(200);
    expect((await qrRes.json()).status).toBe("qr");
    expect(mocks.transitionWhatsappSession).toHaveBeenCalledWith(
      "u-1",
      "o-1",
      "qr",
    );

    mocks.transitionWhatsappSession.mockResolvedValueOnce({
      id: "s-1",
      orgId: "o-1",
      status: "disconnected",
      qrCode: null,
      phone: "628123",
      updatedAt: NOW,
      createdAt: NOW,
    });
    const discReq = new Request("https://app.example/api/whatsapp/session", {
      method: "POST",
      body: JSON.stringify({ action: "disconnect" }),
    });
    const discRes = await POST(discReq);
    expect(discRes.status).toBe(200);
    expect((await discRes.json()).status).toBe("disconnected");
    expect(mocks.transitionWhatsappSession).toHaveBeenLastCalledWith(
      "u-1",
      "o-1",
      "disconnected",
    );
  });
});
