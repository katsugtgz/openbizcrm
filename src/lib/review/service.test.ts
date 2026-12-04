import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError, OrgScopeError } from "@/lib/org-scope";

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
  db.transaction = (async (fn: (tx: typeof db) => Promise<unknown>) =>
    fn(db)) as unknown as typeof db.transaction;
  return { db };
});

vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: fake.requireOrgRole,
}));

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: fake.recordAudit,
}));

import * as svc from "./service";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "11111111-1111-4111-8111-111111111112";
const ORG = "22222222-2222-4222-8222-222222222222";
const FORM_ID = "33333333-3333-4333-8333-333333333331";
const OTHER_FORM_ID = "33333333-3333-4333-8333-333333333332";
const PERIOD_ID = "44444444-4444-4444-8444-444444444441";
const ASSIGNMENT_ID = "55555555-5555-4555-8555-555555555551";

const FIELDS = [
  {
    key: "skor",
    label: "Skor",
    type: "number" as const,
    required: true,
    min: 1,
    max: 5,
  },
];

const ACTIVE_FORM = {
  id: FORM_ID,
  orgId: ORG,
  title: "Review Q4",
  description: null,
  status: "active" as const,
  slug: "review-q4",
  fields: FIELDS,
  createdBy: USER,
  createdAt: new Date("2026-01-01T00:00:00Z"),
};

const OPEN_PERIOD = {
  id: PERIOD_ID,
  orgId: ORG,
  formId: FORM_ID,
  title: "Q4",
  status: "open" as const,
  startDate: null,
  endDate: null,
  results: null,
  createdBy: USER,
  createdAt: new Date("2026-01-02T00:00:00Z"),
};

const PENDING_ASSIGNMENT = {
  id: ASSIGNMENT_ID,
  orgId: ORG,
  periodId: PERIOD_ID,
  reviewerUserId: USER,
  revieweeUserId: OTHER_USER,
  relation: "peer" as const,
  status: "pending" as const,
  createdAt: new Date("2026-01-03T00:00:00Z"),
};

beforeEach(() => {
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockReset();
  fake.requireOrgRole.mockResolvedValue({ role: "member" });
  fake.recordAudit.mockReset();
  fake.recordAudit.mockResolvedValue(undefined);
});

describe("verifyAssignmentToken", () => {
  it("returns false without hitting DB for malformed assignment UUID", async () => {
    const ok = await svc.verifyAssignmentToken("not-a-uuid", FORM_ID, ORG);
    expect(ok).toBe(false);
    expect(fake.queries).toHaveLength(0);
  });

  it("queries assignment joined to period scoped by org and form", async () => {
    fake.rows.push([{ id: ASSIGNMENT_ID }]);
    await expect(
      svc.verifyAssignmentToken(ASSIGNMENT_ID, FORM_ID, ORG),
    ).resolves.toBe(true);
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].sql).toContain('inner join "review_periods"');
    expect(fake.queries[0].params).toEqual([ASSIGNMENT_ID, ORG, FORM_ID, 1]);

    fake.queries.length = 0;
    fake.rows.push([]);
    await expect(
      svc.verifyAssignmentToken(ASSIGNMENT_ID, FORM_ID, ORG),
    ).resolves.toBe(false);
  });
});

describe("AB-BA deadlock prevention lock ordering", () => {
  it("createPeriod acquires pg_advisory_xact_lock BEFORE locking review_forms FOR UPDATE", async () => {
    fake.rows.push([], [ACTIVE_FORM], [OPEN_PERIOD]);

    await svc.createPeriod(USER, ORG, { formId: FORM_ID, title: "Q4" });

    const lockIdx = fake.queries.findIndex((q) =>
      q.sql.includes("pg_advisory_xact_lock"),
    );
    const formLockIdx = fake.queries.findIndex(
      (q) => q.sql.includes('"review_forms"') && /\bfor update\b/i.test(q.sql),
    );
    expect(lockIdx).toBeGreaterThanOrEqual(0);
    expect(formLockIdx).toBeGreaterThan(lockIdx);
    expect(fake.queries[lockIdx].params).toContain(`review:${ORG}`);
  });

  it("submitPublicResponse looks up orgId without FOR UPDATE, acquires pg_advisory_xact_lock BEFORE locking review_forms FOR UPDATE", async () => {
    const response = {
      id: "resp-1",
      orgId: ORG,
      assignmentId: ASSIGNMENT_ID,
      answers: { skor: 4 },
      submittedByUserId: null,
      submittedAt: new Date(),
    };
    fake.rows.push(
      [{ orgId: ORG }], // non-locking slug -> orgId lookup
      [], // pg_advisory_xact_lock
      [ACTIVE_FORM], // review_forms FOR UPDATE
      [PENDING_ASSIGNMENT], // review_assignments FOR UPDATE
      [OPEN_PERIOD], // review_periods FOR UPDATE
      [response], // insert review_responses
      [], // update review_assignments
    );

    const out = await svc.submitPublicResponse("review-q4", ASSIGNMENT_ID, {
      skor: 4,
    });
    expect(out).toEqual(response);

    const lookupIdx = fake.queries.findIndex(
      (q) =>
        q.sql.includes('"review_forms"') &&
        q.sql.includes('"slug"') &&
        !/\bfor update\b/i.test(q.sql),
    );
    const lockIdx = fake.queries.findIndex((q) =>
      q.sql.includes("pg_advisory_xact_lock"),
    );
    const formLockIdx = fake.queries.findIndex(
      (q) => q.sql.includes('"review_forms"') && /\bfor update\b/i.test(q.sql),
    );
    const assignmentLockIdx = fake.queries.findIndex(
      (q) =>
        q.sql.includes('"review_assignments"') && /\bfor update\b/i.test(q.sql),
    );
    const periodLockIdx = fake.queries.findIndex(
      (q) =>
        q.sql.includes('"review_periods"') && /\bfor update\b/i.test(q.sql),
    );

    expect(lookupIdx).toBe(0);
    expect(lockIdx).toBeGreaterThan(lookupIdx);
    expect(formLockIdx).toBeGreaterThan(lockIdx);
    expect(assignmentLockIdx).toBeGreaterThan(formLockIdx);
    expect(periodLockIdx).toBeGreaterThan(assignmentLockIdx);
    expect(fake.queries[lockIdx].params).toContain(`review:${ORG}`);
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });
});

describe("shared review submission core", () => {
  it("submitResponse checks member role, rejects wrong reviewer or double-submit, validates answers, and audits", async () => {
    fake.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("NO_MEMBERSHIP", "Bukan anggota"),
    );
    await expect(
      svc.submitResponse(USER, ORG, ASSIGNMENT_ID, { skor: 4 }),
    ).rejects.toThrow(OrgScopeError);

    // Wrong reviewer -> NotFoundError.
    fake.rows.push(
      [],
      [{ ...PENDING_ASSIGNMENT, reviewerUserId: OTHER_USER }],
    );
    await expect(
      svc.submitResponse(USER, ORG, ASSIGNMENT_ID, { skor: 4 }),
    ).rejects.toThrow(NotFoundError);

    // Already submitted -> explicit duplicate error.
    fake.rows.push([], [{ ...PENDING_ASSIGNMENT, status: "submitted" }]);
    await expect(
      svc.submitResponse(USER, ORG, ASSIGNMENT_ID, { skor: 4 }),
    ).rejects.toThrow("Anda sudah mengirim penilaian untuk orang ini.");

    // Closed period -> rejected.
    fake.rows.push(
      [],
      [PENDING_ASSIGNMENT],
      [{ ...OPEN_PERIOD, status: "closed" }],
    );
    await expect(
      svc.submitResponse(USER, ORG, ASSIGNMENT_ID, { skor: 4 }),
    ).rejects.toThrow("Periode penilaian sudah ditutup.");

    // Invalid answer -> rejected before insert.
    fake.queries.length = 0;
    fake.rows.push([], [PENDING_ASSIGNMENT], [OPEN_PERIOD], [ACTIVE_FORM]);
    await expect(
      svc.submitResponse(USER, ORG, ASSIGNMENT_ID, { skor: 9 }),
    ).rejects.toThrow();
    expect(fake.queries.some((q) => q.sql.includes("insert into"))).toBe(false);

    // Valid authenticated submit -> inserts response, updates assignment, records audit.
    const resp = {
      id: "resp-auth",
      orgId: ORG,
      assignmentId: ASSIGNMENT_ID,
      answers: { skor: 5 },
      submittedByUserId: USER,
      submittedAt: new Date(),
    };
    fake.rows.push(
      [],
      [PENDING_ASSIGNMENT],
      [OPEN_PERIOD],
      [ACTIVE_FORM],
      [resp],
      [],
    );
    await expect(
      svc.submitResponse(USER, ORG, ASSIGNMENT_ID, { skor: 5 }),
    ).resolves.toEqual(resp);
    expect(fake.recordAudit).toHaveBeenCalledWith(
      {
        orgId: ORG,
        userId: USER,
        action: "review.response.submit",
        entity: "review_assignment",
        entityId: ASSIGNMENT_ID,
      },
      expect.anything(),
    );
  });

  it("submitPublicResponse rejects missing/inactive form, mismatched form period, and duplicate submit", async () => {
    // Missing slug -> NotFoundError before lock.
    fake.rows.push([]);
    await expect(
      svc.submitPublicResponse("missing", ASSIGNMENT_ID, { skor: 4 }),
    ).rejects.toThrow(NotFoundError);

    // Inactive form -> NotFoundError.
    fake.rows.push(
      [{ orgId: ORG }],
      [],
      [{ ...ACTIVE_FORM, status: "closed" }],
    );
    await expect(
      svc.submitPublicResponse("review-q4", ASSIGNMENT_ID, { skor: 4 }),
    ).rejects.toThrow(NotFoundError);

    // Already submitted -> explicit duplicate error.
    fake.rows.push(
      [{ orgId: ORG }],
      [],
      [ACTIVE_FORM],
      [{ ...PENDING_ASSIGNMENT, status: "submitted" }],
    );
    await expect(
      svc.submitPublicResponse("review-q4", ASSIGNMENT_ID, { skor: 4 }),
    ).rejects.toThrow("Penilaian untuk tautan ini sudah pernah dikirim.");

    // Period belongs to another form -> NotFoundError.
    fake.rows.push(
      [{ orgId: ORG }],
      [],
      [ACTIVE_FORM],
      [PENDING_ASSIGNMENT],
      [{ ...OPEN_PERIOD, formId: OTHER_FORM_ID }],
    );
    await expect(
      svc.submitPublicResponse("review-q4", ASSIGNMENT_ID, { skor: 4 }),
    ).rejects.toThrow(NotFoundError);
  });
});
