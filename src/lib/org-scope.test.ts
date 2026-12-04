import { describe, it, expect } from "vitest";
import {
  OrgScopeError,
  UUIDContractError,
  assertInternalId,
  hasRole,
  isUuid,
  requireOrgRole,
  requireRole,
  type DbExecutor,
} from "./org-scope";

describe("hasRole", () => {
  it("member berminimalis member", () => {
    expect(hasRole("member", "member")).toBe(true);
  });

  it("member tidak mencukupi admin", () => {
    expect(hasRole("member", "admin")).toBe(false);
  });

  it("admin mencukupi member", () => {
    expect(hasRole("admin", "member")).toBe(true);
  });

  it("owner mencukupi admin", () => {
    expect(hasRole("owner", "admin")).toBe(true);
  });

  it("admin tidak mencukupi owner", () => {
    expect(hasRole("admin", "owner")).toBe(false);
  });

  it("owner berminimalis owner", () => {
    expect(hasRole("owner", "owner")).toBe(true);
  });
});

describe("requireRole", () => {
  it("null => OrgScopeError NO_MEMBERSHIP", () => {
    expect(() => requireRole(null, "member")).toThrow(OrgScopeError);
    expect(() => requireRole(null, "member")).toThrow(/bukan anggota/i);
    const err = catchCode(() => requireRole(null, "member"));
    expect(err).toBe("NO_MEMBERSHIP");
  });

  it("member < admin => OrgScopeError INSUFFICIENT_ROLE", () => {
    const err = catchCode(() => requireRole({ role: "member" }, "admin"));
    expect(err).toBe("INSUFFICIENT_ROLE");
  });

  it("admin >= admin => lolos", () => {
    expect(requireRole({ role: "admin" }, "admin")).toEqual({ role: "admin" });
  });

  it("owner >= member => lolos", () => {
    expect(requireRole({ role: "owner" }, "member")).toEqual({ role: "owner" });
  });

  it("OrgScopeError adalah Error", () => {
    expect(new OrgScopeError("NO_MEMBERSHIP", "x")).toBeInstanceOf(Error);
  });
});

describe("requireOrgRole exec passthrough", () => {
  // Executor palsu: rantai select→from→where→limit seperti drizzle.
  function fakeExec(rows: unknown[]): DbExecutor {
    return {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => rows,
          }),
        }),
      }),
    } as unknown as DbExecutor;
  }
  const UID = "11111111-1111-4111-8111-111111111111";
  const OID = "22222222-2222-4222-8222-222222222222";

  it("memakai executor yang diberikan, bukan pool global (cubic pr10 r2)", async () => {
    const seen = await requireOrgRole(
      UID,
      OID,
      "admin",
      fakeExec([{ role: "admin" }]),
    );
    expect(seen).toEqual({ role: "admin" });
    // Executor tanpa baris => ditolak (bukan baca pool global).
    await expect(
      requireOrgRole(UID, OID, "member", fakeExec([])),
    ).rejects.toBeInstanceOf(OrgScopeError);
  });
});

describe("internal-UUID contract", () => {
  const uuid = "6f9619ff-8b86-d011-b42d-00c04fc964ff";

  it("accepts internal DB UUIDs", () => {
    expect(() => assertInternalId("userId", uuid)).not.toThrow();
    expect(() => assertInternalId("orgId", uuid.toUpperCase())).not.toThrow();
  });

  it("rejects WorkOS user/org IDs with UUIDContractError", () => {
    const e = catchCode(() => assertInternalId("userId", "user_01H5Z3"));
    expect(e).toBeUndefined(); // not an OrgScopeError
    expect(() => assertInternalId("userId", "user_01H5Z3")).toThrow(
      UUIDContractError,
    );
    expect(() => assertInternalId("orgId", "org_01H5Z3")).toThrow(
      UUIDContractError,
    );
    try {
      assertInternalId("orgId", "org_01H5Z3");
    } catch (err) {
      expect(err).toBeInstanceOf(UUIDContractError);
      expect((err as UUIDContractError).parameter).toBe("orgId");
    }
  });
});

describe("isUuid", () => {
  it("accepts canonical PostgreSQL hex UUIDs case-insensitively", () => {
    expect(isUuid("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isUuid("00000000-0000-0000-0000-000000000000")).toBe(true);
    expect(isUuid("6F9619FF-8B86-D011-B42D-00C04FC964FF")).toBe(true);
    expect(isUuid("11111111-1111-1111-1111-111111111111")).toBe(true);
  });

  it("rejects WorkOS IDs, empty, truncated, and injection strings", () => {
    expect(isUuid("")).toBe(false);
    expect(isUuid("user_01H5Z3")).toBe(false);
    expect(isUuid("org_01H5Z3")).toBe(false);
    expect(isUuid("550e8400-e29b-41d4-a716")).toBe(false);
    expect(isUuid('x";\r\nFoo: bar')).toBe(false);
    expect(isUuid("1' OR '1'='1")).toBe(false);
  });
});

function catchCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof OrgScopeError ? e.code : undefined;
  }
  return undefined;
}

// requireOrgRole UUID-contract is exercised at the DB layer
// (src/lib/repos/repos.integration.test.ts); here we pin the pure predicate.
