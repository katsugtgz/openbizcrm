import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetRateLimits } from "@/app/api/_lib/guards";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  resolveAiConfig: vi.fn(),
  transcribeAudioBuffer: vi.fn(),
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
vi.mock("@/lib/ai/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/provider")>()),
  resolveAiConfig: mocks.resolveAiConfig,
}));
vi.mock("@/lib/ai/transcribe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/transcribe")>()),
  transcribeAudioBuffer: mocks.transcribeAudioBuffer,
}));

import { POST } from "./route";

describe("POST /api/ai/transcribe (H14 + L14)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetRateLimits();
    mocks.getSession.mockResolvedValue({ id: "w-1", email: "a@b.id" });
    mocks.resolveSessionIds.mockResolvedValue({ userId: "u-1", orgId: "o-1" });
    mocks.requireOrgRole.mockResolvedValue({ role: "member" });
    mocks.resolveAiConfig.mockReturnValue({
      baseURL: "https://ai.example.com/v1",
      apiKey: "test-key",
      model: "gpt-4o-mini",
    });
  });

  it("L14: rejects typeless, nameless blob with 400 instead of silently defaulting to audio/webm", async () => {
    const fd = new FormData();
    // Explicitly omit MIME type and use a nameless/non-audio filename
    fd.set(
      "file",
      new File([new Uint8Array([1, 2, 3, 4])], "blob", { type: "" }),
    );
    const req = new Request("https://app.example/api/ai/transcribe", {
      method: "POST",
      body: fd,
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(mocks.transcribeAudioBuffer).not.toHaveBeenCalled();
  });

  it("H14: returns 413 when declared content-length or stream exceeds multipart ceiling", async () => {
    const req = new Request("https://app.example/api/ai/transcribe", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=----x",
        "content-length": String(12 * 1024 * 1024),
      },
      body: "small",
    });

    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(mocks.transcribeAudioBuffer).not.toHaveBeenCalled();
  });
});
