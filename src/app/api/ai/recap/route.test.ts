import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigError } from "@/lib/ai/provider";
import { ValidationError } from "@/lib/safe-redirect-error";
import { __resetRateLimits } from "@/app/api/_lib/guards";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  generateMeetingRecap: vi.fn(),
  listMeetingRecaps: vi.fn(),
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
vi.mock("@/lib/ai/recap", () => ({
  generateMeetingRecap: mocks.generateMeetingRecap,
  listMeetingRecaps: mocks.listMeetingRecaps,
}));

import { GET, POST } from "./route";

describe("/api/ai/recap route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetRateLimits();
    mocks.getSession.mockResolvedValue({ id: "w-1", email: "a@b.id" });
    mocks.resolveSessionIds.mockResolvedValue({
      userId: "u-1",
      orgId: "o-1",
    });
    mocks.requireOrgRole.mockResolvedValue({ role: "member" });
  });

  it("GET lists org recaps and rejects unauthenticated requests", async () => {
    mocks.getSession.mockResolvedValueOnce(null);
    expect((await GET()).status).toBe(401);

    mocks.listMeetingRecaps.mockResolvedValueOnce([
      { id: "r-1", title: "Rapat 1", summary: "Ok", actionItems: [] },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).recaps).toHaveLength(1);
  });

  it("POST returns 503 with Indonesian AI_GATEWAY_URL guidance on ConfigError", async () => {
    mocks.generateMeetingRecap.mockRejectedValueOnce(
      new ConfigError("AI_GATEWAY_URL belum disetel."),
    );
    const req = new Request("https://app.example/api/ai/recap", {
      method: "POST",
      body: JSON.stringify({ title: "Rapat", transcript: "Halo tim" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toContain("AI_GATEWAY_URL");
  });

  it("POST enforces CSRF, validation 400, and returns 201 on success", async () => {
    const evil = new Request("https://app.example/api/ai/recap", {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: JSON.stringify({ title: "R", transcript: "T" }),
    });
    expect((await POST(evil)).status).toBe(403);

    mocks.generateMeetingRecap.mockRejectedValueOnce(
      new ValidationError("Judul rapat wajib diisi."),
    );
    const bad = new Request("https://app.example/api/ai/recap", {
      method: "POST",
      body: JSON.stringify({ title: "", transcript: "T" }),
    });
    expect((await POST(bad)).status).toBe(400);

    mocks.generateMeetingRecap.mockResolvedValueOnce({
      id: "recap-1",
      title: "Rapat Q4",
      summary: "Ringkas",
      actionItems: ["Kirim laporan"],
    });
    const ok = new Request("https://app.example/api/ai/recap", {
      method: "POST",
      body: JSON.stringify({ title: "Rapat Q4", transcript: "Isi rapat" }),
    });
    const res = await POST(ok);
    expect(res.status).toBe(201);
    expect((await res.json()).recap.id).toBe("recap-1");
  });
});
