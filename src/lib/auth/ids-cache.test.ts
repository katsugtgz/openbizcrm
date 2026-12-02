import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Kontrak memo per render untuk resolveSessionIds, tanpa DB. cache() React
 * diganti memo per render: satu hasil per (fungsi, argumen) selama satu
 * render, render baru mulai dari kosong.
 */

type Results = Map<unknown, Map<unknown, unknown>>;

const { render, USER, ORG, fake } = vi.hoisted(() => {
  const USER = "22222222-2222-4222-8222-222222222222";
  const ORG = "11111111-1111-4111-8111-111111111111";
  return {
    /** Penyimpanan memo render yang sedang berjalan; ganti = render baru. */
    render: { current: new Map() as Results },
    USER,
    ORG,
    fake: {
      user: {
        id: USER,
        name: "Owner",
        workosUserId: "seed-owner-1",
        email: "owner@contoh.co.id",
        avatarUrl: null,
        currentOrgId: ORG,
        needsOrg: false,
      },
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const NO_ARGS = Symbol("no-args");
  return {
    ...actual,
    cache:
      <Args extends unknown[], Result>(fn: (...args: Args) => Result) =>
      (...args: Args): Result => {
        // Satu argumen objek (mis. user sesi) = kunci identitas.
        const key = args.length === 0 ? NO_ARGS : args[0];
        let results = render.current.get(fn);
        if (!results) render.current.set(fn, (results = new Map()));
        if (!results.has(key)) results.set(key, fn(...args));
        return results.get(key) as Result;
      },
  };
});

vi.mock("@/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  type Table = Parameters<typeof getTableName>[0];
  const answer = (name: string) =>
    name === "organizations" ? [{ id: ORG }] : [{ id: "m1" }];
  const chain = (rows: unknown[]) => {
    const c = {
      where: () => c,
      limit: () => c,
      then: (done: (value: unknown) => unknown) =>
        Promise.resolve(rows).then(done),
    };
    return c;
  };
  return {
    db: {
      select: () => ({
        from: (table: Table) => chain(answer(getTableName(table))),
      }),
    },
  };
});

vi.mock("@/lib/repos/user-repo", () => ({
  getUserByWorkosId: vi.fn<(id: string) => Promise<typeof fake.user | null>>(),
}));

// Mode fake aktif: provisioning AuthKit tidak dijalankan, user tak dikenal
// resolve null.
vi.mock("./index", () => ({ fakeSessionActive: () => true }));

const SESSION = {
  id: "seed-owner-1",
  email: "owner@contoh.co.id",
  sessionId: "fake-session",
};

// Impor statis aman: @/db sudah di-fake di atas, tidak ada koneksi dibuka.
import { getUserByWorkosId } from "@/lib/repos/user-repo";
import { resolveSessionIds } from "./ids";

beforeEach(() => {
  render.current = new Map();
  vi.mocked(getUserByWorkosId).mockReset();
  vi.mocked(getUserByWorkosId).mockResolvedValue(fake.user);
});

describe("resolveSessionIds — memo per render", () => {
  it("bacaan sukses dibagikan ke pemanggil lain di render yang sama", async () => {
    const ids = { userId: USER, orgId: ORG };
    await expect(resolveSessionIds(SESSION)).resolves.toEqual(ids);
    // Sedang berjalan maupun selesai: satu bacaan DB untuk keduanya.
    const first = resolveSessionIds(SESSION);
    const second = resolveSessionIds(SESSION);
    await expect(first).resolves.toEqual(ids);
    await expect(second).resolves.toEqual(ids);
    await expect(resolveSessionIds(SESSION)).resolves.toEqual(ids);
    expect(getUserByWorkosId).toHaveBeenCalledTimes(1);
  });

  it("null tidak diingat: pemanggil berikutnya di render yang sama membaca ulang", async () => {
    vi.mocked(getUserByWorkosId)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(fake.user);
    await expect(resolveSessionIds(SESSION)).resolves.toBeNull();
    await expect(resolveSessionIds(SESSION)).resolves.toEqual({
      userId: USER,
      orgId: ORG,
    });
    expect(getUserByWorkosId).toHaveBeenCalledTimes(2);
  });

  it("error tidak diingat: pemanggil berikutnya di render yang sama mencoba lagi", async () => {
    vi.mocked(getUserByWorkosId)
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce(fake.user);
    await expect(resolveSessionIds(SESSION)).rejects.toThrow("db down");
    await expect(resolveSessionIds(SESSION)).resolves.toEqual({
      userId: USER,
      orgId: ORG,
    });
    expect(getUserByWorkosId).toHaveBeenCalledTimes(2);
  });
});
