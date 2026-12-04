import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const setCookie = vi.fn();

vi.mock("next/headers", () => ({
  cookies: async () => ({ set: setCookie }),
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

beforeEach(() => {
  process.env.AUTH_FAKE = "1";
  setCookie.mockClear();
});

afterEach(() => {
  if (previousAuthFake === undefined) delete process.env.AUTH_FAKE;
  else process.env.AUTH_FAKE = previousAuthFake;
  // NODE_ENV is restored to its original value, including "was unset before".
  vi.unstubAllEnvs();
});

describe("fakeSignInAction (dev-only, AUTH_FAKE=1)", () => {
  it("id yang ada di daftar: cookie sesi dibuat lalu masuk ke dashboard", async () => {
    await expect(redirectTarget(signIn("seed-owner-1"))).resolves.toBe(
      "/dashboard",
    );
    expect(setCookie).toHaveBeenCalledTimes(1);
    const [name, value] = setCookie.mock.calls[0];
    expect(name).toBe("ob_fake_session");
    expect(String(value).startsWith("seed-owner-1:")).toBe(true);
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
      await expect(redirectTarget(signIn(id))).resolves.toBe("/login");
      expect(setCookie).not.toHaveBeenCalled();
    }
  });

  it("AUTH_FAKE tidak aktif: selalu ke /login tanpa menyentuh cookie", async () => {
    delete process.env.AUTH_FAKE;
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
});
