import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const setCookie = vi.fn();
const deleteCookie = vi.fn();

vi.mock("next/headers", () => ({
  cookies: async () => ({ set: setCookie, delete: deleteCookie }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT;${url}`);
  },
}));

import { fakeSignInAction } from "./fake-sign-in";

const signIn = (id: string) => {
  const formData = new FormData();
  formData.set("id", id);
  return fakeSignInAction(formData);
};

/** Tujuan redirect dari satu pemanggilan action ("no redirect" bila tidak redirect). */
const redirectTarget = (p: Promise<void>) =>
  p.then(
    () => "no redirect",
    (e: Error) =>
      /^NEXT_REDIRECT;(.+)$/.exec(e.message)?.[1] ?? `error: ${e.message}`,
  );

const previousAuthFake = process.env.AUTH_FAKE;
const previousShowcaseMode = process.env.SHOWCASE_MODE;

beforeEach(() => {
  process.env.AUTH_FAKE = "1";
  delete process.env.SHOWCASE_MODE;
  setCookie.mockClear();
  deleteCookie.mockClear();
});

afterEach(() => {
  if (previousAuthFake === undefined) delete process.env.AUTH_FAKE;
  else process.env.AUTH_FAKE = previousAuthFake;
  if (previousShowcaseMode === undefined) delete process.env.SHOWCASE_MODE;
  else process.env.SHOWCASE_MODE = previousShowcaseMode;
  // NODE_ENV is restored to its original value, including "was unset before".
  vi.unstubAllEnvs();
});

describe("fakeSignInAction (dev-only AUTH_FAKE=1 & explicit SHOWCASE_MODE=1)", () => {
  it("id yang ada di daftar: membersihkan ob_active_org, membuat cookie sesi lalu masuk ke dashboard", async () => {
    await expect(redirectTarget(signIn("seed-owner-1"))).resolves.toBe(
      "/dashboard",
    );
    expect(deleteCookie).toHaveBeenCalledWith("ob_active_org");
    expect(setCookie).toHaveBeenCalledTimes(1);
    const [name, value, opts] = setCookie.mock.calls[0];
    expect(name).toBe("ob_fake_session");
    expect(String(value).startsWith("seed-owner-1:")).toBe(true);
    expect(opts).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
  });

  it("id di luar daftar ditolak tanpa menyentuh cookie, termasuk nama properti bawaan Object", async () => {
    // FAKE_USERS["constructor"] dll. adalah fungsi bawaan Object (truthy), bukan
    // pengguna: pembacaan lewat bracket saja tidak cukup menolaknya.
    for (const id of [
      "tidak-ada",
      "constructor",
      "toString",
      "hasOwnProperty",
      "__proto__",
    ]) {
      setCookie.mockClear();
      deleteCookie.mockClear();
      await expect(redirectTarget(signIn(id))).resolves.toBe("/login");
      expect(setCookie).not.toHaveBeenCalled();
      expect(deleteCookie).not.toHaveBeenCalled();
    }
  });

  it("AUTH_FAKE dan SHOWCASE_MODE tidak aktif: selalu ke /login tanpa menyentuh cookie", async () => {
    delete process.env.AUTH_FAKE;
    delete process.env.SHOWCASE_MODE;
    await expect(redirectTarget(signIn("seed-owner-1"))).resolves.toBe(
      "/login",
    );
    expect(setCookie).not.toHaveBeenCalled();
  });

  // Fail-closed in production: an AUTH_FAKE=1 left behind in env cannot
  // produce a fake session, even when the id is on the list.
  it("NODE_ENV=production: ke /login tanpa cookie walau AUTH_FAKE=1", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(redirectTarget(signIn("seed-owner-1"))).resolves.toBe(
      "/login",
    );
    expect(setCookie).not.toHaveBeenCalled();
  });

  it("NODE_ENV=production + SHOWCASE_MODE=1 (tanpa WorkOS): mengizinkan login allowlist dengan cookie secure", async () => {
    delete process.env.AUTH_FAKE;
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SHOWCASE_MODE", "1");
    vi.stubEnv("WORKOS_API_KEY", "");
    vi.stubEnv("WORKOS_CLIENT_ID", "");
    vi.stubEnv("WORKOS_COOKIE_PASSWORD", "");
    await expect(redirectTarget(signIn("seed-admin-1"))).resolves.toBe(
      "/dashboard",
    );
    expect(deleteCookie).toHaveBeenCalledWith("ob_active_org");
    expect(setCookie).toHaveBeenCalledTimes(1);
    const [name, value, opts] = setCookie.mock.calls[0];
    expect(name).toBe("ob_fake_session");
    expect(String(value).startsWith("seed-admin-1:")).toBe(true);
    expect(opts).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
    });
  });

  it("NODE_ENV=production + SHOWCASE_MODE=1 + WorkOS hadir: ditolak ke /login", async () => {
    delete process.env.AUTH_FAKE;
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SHOWCASE_MODE", "1");
    vi.stubEnv("WORKOS_API_KEY", "sk_live_x");
    vi.stubEnv("WORKOS_CLIENT_ID", "client_x");
    vi.stubEnv("WORKOS_COOKIE_PASSWORD", "c".repeat(32));
    await expect(redirectTarget(signIn("seed-owner-1"))).resolves.toBe(
      "/login",
    );
    expect(setCookie).not.toHaveBeenCalled();
  });
});
