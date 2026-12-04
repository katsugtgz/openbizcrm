import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrgScopeError } from "@/lib/org-scope";

type Query = { sql: string; params: unknown[] };

const fake = vi.hoisted(() => ({
  queries: [] as Query[],
  rows: [] as unknown[][],
  requireOrgRole: vi.fn(),
  recordAudit: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const schema = await import("@/db/schema");
  const db = drizzle.mock({ schema });
  type Prepared = ReturnType<typeof db._.session.prepareQuery>;
  db._.session.prepareQuery = ((query: Query) => {
    fake.queries.push({ sql: query.sql, params: query.params });
    const prepared = {
      execute: async () => fake.rows.shift() ?? [],
      setToken: () => prepared,
    };
    return prepared as unknown as Prepared;
  }) as typeof db._.session.prepareQuery;
  return { db };
});

vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: fake.requireOrgRole,
}));

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: fake.recordAudit,
}));

import { createAnnouncement, listAnnouncements } from "./service";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const ANN_1 = "33333333-3333-4333-8333-333333333331";

beforeEach(() => {
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockReset();
  fake.requireOrgRole.mockResolvedValue({ role: "admin" });
  fake.recordAudit.mockReset();
  fake.recordAudit.mockResolvedValue(undefined);
});

describe("announcements service", () => {
  it("createAnnouncement enforces admin role before touching DB", async () => {
    fake.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("INSUFFICIENT_ROLE", "Butuh admin"),
    );

    await expect(
      createAnnouncement(USER, ORG, { title: "Judul", body: "Isi" }),
    ).rejects.toThrow(OrgScopeError);
    expect(fake.requireOrgRole).toHaveBeenCalledWith(USER, ORG, "admin");
    expect(fake.queries).toHaveLength(0);
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });

  it("createAnnouncement inserts announcement and records audit", async () => {
    const created = {
      id: ANN_1,
      orgId: ORG,
      title: "Rapat Q4",
      body: "Jam 10 WIB",
      createdBy: USER,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    };
    fake.rows.push([created]);

    const res = await createAnnouncement(USER, ORG, {
      title: "Rapat Q4",
      body: "Jam 10 WIB",
    });

    expect(res).toEqual(created);
    expect(fake.requireOrgRole).toHaveBeenCalledWith(USER, ORG, "admin");
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].sql).toContain('insert into "announcements"');
    expect(fake.recordAudit).toHaveBeenCalledWith({
      orgId: ORG,
      userId: USER,
      action: "announcement.create",
      entity: "announcement",
      entityId: ANN_1,
    });
  });

  it("listAnnouncements reads full history when no limit is given", async () => {
    await listAnnouncements(ORG);

    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].sql).toContain('"announcements"."org_id" = $1');
    expect(fake.queries[0].sql).not.toMatch(/limit/i);
    expect(fake.queries[0].params).toEqual([ORG]);
  });

  it("listAnnouncements limits newest rows when limit is given", async () => {
    await listAnnouncements(ORG, { limit: 5 });

    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].sql).toMatch(
      /order by "announcements"\."created_at" desc limit \$2$/,
    );
    expect(fake.queries[0].params).toEqual([ORG, 5]);
  });
});
