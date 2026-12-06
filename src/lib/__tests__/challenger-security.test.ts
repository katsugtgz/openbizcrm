import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { safeActionError } from "@/lib/safe-redirect-error";

describe("Gate 2 Challenger: Auth & Cookie Forgery Probes", () => {
  const savedEnv = { ...process.env };
  let cookieValues: Record<string, string> = {};
  const deletedCookies: string[] = [];
  const setCookies: Array<{ name: string; value: string; opts: unknown }> = [];

  beforeEach(() => {
    process.env = { ...savedEnv };
    delete process.env.AUTH_FAKE;
    delete process.env.SHOWCASE_MODE;
    delete process.env.WORKOS_API_KEY;
    delete process.env.WORKOS_CLIENT_ID;
    delete process.env.WORKOS_COOKIE_PASSWORD;
    delete process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI;
    cookieValues = {};
    deletedCookies.length = 0;
    setCookies.length = 0;

    vi.doMock("next/headers", () => ({
      cookies: async () => ({
        get: (name: string) =>
          Object.hasOwn(cookieValues, name)
            ? { value: cookieValues[name] }
            : undefined,
        set: (name: string, value: string, opts: unknown) => {
          setCookies.push({ name, value, opts });
          cookieValues[name] = value;
        },
        delete: (name: string) => {
          deletedCookies.push(name);
          delete cookieValues[name];
        },
      }),
    }));
    vi.doMock("next/navigation", () => ({
      redirect: (url: string) => {
        throw new Error(`NEXT_REDIRECT;${url}`);
      },
    }));
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.doUnmock("next/headers");
    vi.doUnmock("next/navigation");
    vi.resetModules();
  });

  it("AUTH_FAKE=1 in NODE_ENV=production without SHOWCASE_MODE=1 fails closed even with valid ob_fake_session cookie", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.AUTH_FAKE = "1";
    cookieValues.ob_fake_session = "seed-owner-1:forged-sess";

    const { isDemoLoginActive, isShowcaseModeEnabled } =
      await import("@/lib/auth/config");
    const { fakeSessionActive, session } = await import("@/lib/auth");
    const { SessionFake } = await import("@/lib/auth/fake");

    expect(isShowcaseModeEnabled()).toBe(false);
    expect(isDemoLoginActive()).toBe(false);
    expect(fakeSessionActive()).toBe(false);
    // SessionFake must ignore ob_fake_session cookie when demo login is inactive.
    await expect(SessionFake.getSession()).resolves.toBeNull();
    // Top-level session picker picks AuthKit (fails closed outside Next WorkOS runtime, never returns fake user).
    await expect(session.getSession().catch(() => null)).resolves.toBeNull();
  });

  it("SHOWCASE_MODE=1 with WorkOS env present disables showcase and fake login", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.SHOWCASE_MODE = "1";
    process.env.WORKOS_API_KEY = "sk_live_probe";
    process.env.WORKOS_CLIENT_ID = "client_probe";
    process.env.WORKOS_COOKIE_PASSWORD = "p".repeat(32);
    cookieValues.ob_fake_session = "seed-owner-1:forged-sess";

    const { isDemoLoginActive, isShowcaseModeEnabled } =
      await import("@/lib/auth/config");
    const { fakeSessionActive } = await import("@/lib/auth");
    const { SessionFake } = await import("@/lib/auth/fake");
    const { fakeSignInAction } = await import("@/app/actions/fake-sign-in");

    expect(isShowcaseModeEnabled()).toBe(false);
    expect(isDemoLoginActive()).toBe(false);
    expect(fakeSessionActive()).toBe(false);
    await expect(SessionFake.getSession()).resolves.toBeNull();

    const fd = new FormData();
    fd.set("id", "seed-owner-1");
    await expect(fakeSignInAction(fd)).rejects.toThrow("NEXT_REDIRECT;/login");
    expect(setCookies).toHaveLength(0);
  });

  it("SHOWCASE_MODE=1 rejects forged ob_fake_session cookies (attacker-1:sess and prototype keys)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.SHOWCASE_MODE = "1";

    const { SessionFake, setFakeUser } = await import("@/lib/auth/fake");
    // Even if a prior fixture existed in memory, request cookie check takes precedence and must return null.
    setFakeUser({
      id: "seed-owner-1",
      email: "owner@contoh.co.id",
      sessionId: "stale-fixture",
    });

    for (const forged of [
      "attacker-1:sess",
      "constructor:sess",
      "__proto__:sess",
      "toString:sess",
      "seed-owner-1:",
      "seed-owner-1",
      "",
    ]) {
      cookieValues.ob_fake_session = forged;
      await expect(SessionFake.getSession()).resolves.toBeNull();
    }

    // Valid allowlisted seed id works in SHOWCASE_MODE=1 without WorkOS.
    cookieValues.ob_fake_session = "seed-member-1:valid-sess";
    await expect(SessionFake.getSession()).resolves.toMatchObject({
      id: "seed-member-1",
      email: "member@contoh.co.id",
      sessionId: "valid-sess",
    });
  });

  it("signOutAction and fakeSignInAction clear ob_active_org cookie", async () => {
    process.env.AUTH_FAKE = "1";
    cookieValues.ob_active_org = "22222222-2222-4222-8222-222222222222";
    cookieValues.ob_fake_session = "seed-owner-1:sess-1";

    const { signOutAction } = await import("@/app/actions/sign-out");
    await expect(signOutAction()).rejects.toThrow("NEXT_REDIRECT;/");
    expect(deletedCookies).toContain("ob_active_org");
    expect(deletedCookies).toContain("ob_fake_session");
    expect(cookieValues.ob_active_org).toBeUndefined();
    expect(cookieValues.ob_fake_session).toBeUndefined();

    // Now simulate stale ob_active_org before switching demo user via fakeSignInAction.
    deletedCookies.length = 0;
    cookieValues.ob_active_org = "22222222-2222-4222-8222-222222222222";
    const { fakeSignInAction } = await import("@/app/actions/fake-sign-in");
    const fd = new FormData();
    fd.set("id", "seed-admin-1");
    await expect(fakeSignInAction(fd)).rejects.toThrow(
      "NEXT_REDIRECT;/dashboard",
    );
    expect(deletedCookies).toContain("ob_active_org");
    expect(cookieValues.ob_active_org).toBeUndefined();
    expect(cookieValues.ob_fake_session).toMatch(/^seed-admin-1:fake-/);
  });
});

describe("Gate 2 Challenger: safeActionError Leakage Probes", () => {
  it("never leaks raw PG 23505, table/constraint names, Drizzle query text, or connection strings", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const fallback = "Terjadi kesalahan saat menyimpan data.";
      const cases: unknown[] = [
        Object.assign(
          new Error(
            'duplicate key value violates unique constraint "employees_org_no_unique"',
          ),
          {
            name: "error",
            code: "23505",
            severity: "ERROR",
            table: "employees",
            constraint: "employees_org_no_unique",
            detail: "Key (org_id, employee_no)=(..., EMP-001) already exists.",
          },
        ),
        Object.assign(
          new Error(
            'Failed query: insert into "employees" ("org_id", "name") values ($1, $2)',
          ),
          {
            name: "DrizzleQueryError",
            cause: {
              code: "23505",
              table: "employees",
              constraint: "employees_org_no_unique",
            },
          },
        ),
        new Error(
          "connect ECONNREFUSED postgresql://app_user:s3cr3tPass@prod-db.internal:5432/openbizcrm",
        ),
        Object.assign(new Error("raw 23505 leak on PayrollError"), {
          name: "PayrollError",
          code: "23505",
          severity: "ERROR",
        }),
      ];

      for (const err of cases) {
        const msg = safeActionError(err, fallback);
        expect(msg).toBe(fallback);
        expect(msg).not.toContain("23505");
        expect(msg).not.toContain("employees");
        expect(msg).not.toContain("postgresql://");
        expect(msg).not.toContain("s3cr3tPass");
        expect(msg).not.toContain("Failed query");
      }
    } finally {
      spy.mockRestore();
    }
  });
});
