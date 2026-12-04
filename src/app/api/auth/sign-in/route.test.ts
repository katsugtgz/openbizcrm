import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSignInUrl: vi.fn(),
  isDemoLoginActive: vi.fn(),
  isWorkosConfigured: vi.fn(),
}));

vi.mock("@workos-inc/authkit-nextjs", () => ({
  getSignInUrl: mocks.getSignInUrl,
}));
vi.mock("@/lib/auth/config", () => ({
  isDemoLoginActive: mocks.isDemoLoginActive,
  isWorkosConfigured: mocks.isWorkosConfigured,
}));

import { GET } from "./route";

describe("GET /api/auth/sign-in (C1 + reverse-proxy safety)", () => {
  const savedAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_APP_URL;
  });

  afterEach(() => {
    if (savedAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = savedAppUrl;
  });

  it("redirects to WorkOS authorize URL with Cache-Control: no-store, private", async () => {
    mocks.isDemoLoginActive.mockReturnValue(false);
    mocks.isWorkosConfigured.mockReturnValue(true);
    mocks.getSignInUrl.mockResolvedValueOnce(
      "https://api.workos.com/user_management/authorize?client_id=test",
    );

    const res = await GET();
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://api.workos.com/user_management/authorize?client_id=test",
    );
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    expect(mocks.getSignInUrl).toHaveBeenCalledTimes(1);
  });

  it("redirects unconfigured/demo fallback to relative /login (or NEXT_PUBLIC_APP_URL) with no-store", async () => {
    mocks.isDemoLoginActive.mockReturnValue(true);
    mocks.isWorkosConfigured.mockReturnValue(false);

    const relRes = await GET();
    expect(relRes.status).toBe(307);
    expect(relRes.headers.get("location")).toBe("/login");
    expect(relRes.headers.get("cache-control")).toBe("no-store, private");
    expect(mocks.getSignInUrl).not.toHaveBeenCalled();

    process.env.NEXT_PUBLIC_APP_URL = "https://crm.example.co.id/app";
    const pubRes = await GET();
    expect(pubRes.status).toBe(307);
    expect(pubRes.headers.get("location")).toBe(
      "https://crm.example.co.id/login",
    );
    expect(pubRes.headers.get("cache-control")).toBe("no-store, private");
  });
});
