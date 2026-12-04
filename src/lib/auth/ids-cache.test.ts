import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Per-render memo contract for resolveSessionIds, without a DB. React cache()
 * is replaced by a per-render memo: one result per (function, argument) for
 * one render, a new render starts from empty.
 */

type Results = Map<unknown, Map<unknown, unknown>>;

const { render, USER, ORG, fake } = vi.hoisted(() => {
  const USER = "22222222-2222-4222-8222-222222222222";
  const ORG = "11111111-1111-4111-8111-111111111111";
  return {
    /** Memo storage of the render in progress; replace = new render. */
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
        // One object argument (e.g. the session user) = identity key.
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
    name === "organizations" ? [{ id: ORG }] : [{ id: "m1", role: "owner" }];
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

// Fake mode active: AuthKit provisioning does not run, an unknown user
// resolves null.
vi.mock("./index", () => ({ fakeSessionActive: () => true }));

const SESSION = {
  id: "seed-owner-1",
  email: "owner@contoh.co.id",
  sessionId: "fake-session",
};

// Static import is safe: @/db is already faked above, no connection is opened.
import { getUserByWorkosId } from "@/lib/repos/user-repo";
import { resolveSessionIds } from "./ids";

beforeEach(() => {
  render.current = new Map();
  vi.mocked(getUserByWorkosId).mockReset();
  vi.mocked(getUserByWorkosId).mockResolvedValue(fake.user);
});

describe("resolveSessionIds — memo per render", () => {
  it("bacaan sukses dibagikan ke pemanggil lain di render yang sama", async () => {
    const ids = { userId: USER, orgId: ORG, role: "owner" as const };
    await expect(resolveSessionIds(SESSION)).resolves.toEqual(ids);
    // In flight or finished: one DB read for both.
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
      role: "owner",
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
      role: "owner",
    });
    expect(getUserByWorkosId).toHaveBeenCalledTimes(2);
  });
});
