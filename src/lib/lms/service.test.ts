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
  return { db };
});

vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: fake.requireOrgRole,
}));

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: fake.recordAudit,
}));

import {
  addMaterial,
  completeCourse,
  countCompletedCourses,
  createCourse,
  listCompletions,
  listCourses,
  listCoursesWithMaterials,
  listMaterials,
} from "./service";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const COURSE_1 = "33333333-3333-4333-8333-333333333331";
const COURSE_2 = "33333333-3333-4333-8333-333333333332";
const COURSE_3 = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockReset();
  fake.requireOrgRole.mockResolvedValue({ role: "member" });
  fake.recordAudit.mockReset();
  fake.recordAudit.mockResolvedValue(undefined);
});

describe("lms service", () => {
  it("listCourses queries once scoped to org ordered newest first", async () => {
    const course = {
      id: COURSE_1,
      orgId: ORG,
      title: "Onboarding",
      description: null,
      createdBy: USER,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    };
    fake.rows.push([course]);

    const res = await listCourses(ORG);

    expect(res).toEqual([course]);
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].sql).toContain('"courses"."org_id" = $1');
    expect(fake.queries[0].sql).toContain('order by "courses"."created_at" desc');
    expect(fake.queries[0].params).toEqual([ORG]);
  });

  it("listMaterials throws NotFoundError when course is missing in org", async () => {
    fake.rows.push([]);

    await expect(listMaterials(ORG, COURSE_1)).rejects.toThrow(NotFoundError);
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].params).toEqual([COURSE_1, ORG, 1]);
  });

  it("listMaterials checks course ownership then queries materials scoped to org and course", async () => {
    const material = {
      id: "44444444-4444-4444-8444-444444444441",
      orgId: ORG,
      courseId: COURSE_1,
      title: "Modul 1",
      content: "Isi",
      createdAt: new Date("2026-01-02T00:00:00Z"),
    };
    fake.rows.push([{ id: COURSE_1 }], [material]);

    const res = await listMaterials(ORG, COURSE_1);

    expect(res).toEqual([material]);
    expect(fake.queries).toHaveLength(2);
    expect(fake.queries[1].sql).toContain('"course_materials"."org_id" = $1');
    expect(fake.queries[1].sql).toContain('"course_materials"."course_id" = $2');
    expect(fake.queries[1].sql).toContain(
      'order by "course_materials"."created_at" asc',
    );
    expect(fake.queries[1].params).toEqual([ORG, COURSE_1]);
  });

  it("listCompletions queries once scoped to org and user", async () => {
    const completion = {
      id: "55555555-5555-4555-8555-555555555551",
      orgId: ORG,
      courseId: COURSE_1,
      userId: USER,
      completedAt: new Date("2026-01-03T00:00:00Z"),
    };
    fake.rows.push([completion]);

    const res = await listCompletions(ORG, USER);

    expect(res).toEqual([completion]);
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].params).toEqual([ORG, USER]);
  });

  it("listCoursesWithMaterials runs 1 query and skips materials lookup when courses are empty", async () => {
    fake.rows.push([]);

    const res = await listCoursesWithMaterials(ORG);

    expect(res).toEqual([]);
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].params).toEqual([ORG]);
  });

  it("listCoursesWithMaterials batches materials in 2 queries for N courses without N+1", async () => {
    const courses = [
      {
        id: COURSE_1,
        orgId: ORG,
        title: "Course 1",
        description: null,
        createdBy: USER,
        createdAt: new Date("2026-01-03T00:00:00Z"),
      },
      {
        id: COURSE_2,
        orgId: ORG,
        title: "Course 2",
        description: "Desc",
        createdBy: USER,
        createdAt: new Date("2026-01-02T00:00:00Z"),
      },
      {
        id: COURSE_3,
        orgId: ORG,
        title: "Course 3",
        description: null,
        createdBy: USER,
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
    ];
    const m1 = {
      id: "m1",
      orgId: ORG,
      courseId: COURSE_1,
      title: "M1",
      content: "C1",
      createdAt: new Date("2026-01-01T01:00:00Z"),
    };
    const m2 = {
      id: "m2",
      orgId: ORG,
      courseId: COURSE_1,
      title: "M2",
      content: "C2",
      createdAt: new Date("2026-01-01T02:00:00Z"),
    };
    const m3 = {
      id: "m3",
      orgId: ORG,
      courseId: COURSE_2,
      title: "M3",
      content: "C3",
      createdAt: new Date("2026-01-01T03:00:00Z"),
    };
    fake.rows.push(courses, [m1, m2, m3]);

    const res = await listCoursesWithMaterials(ORG);

    expect(fake.queries).toHaveLength(2);
    expect(fake.queries[1].sql).toContain('"course_materials"."org_id" = $1');
    expect(fake.queries[1].sql).toContain('"course_materials"."course_id" in');
    expect(fake.queries[1].params).toEqual([ORG, COURSE_1, COURSE_2, COURSE_3]);
    expect(res).toEqual([
      { ...courses[0], materials: [m1, m2] },
      { ...courses[1], materials: [m3] },
      { ...courses[2], materials: [] },
    ]);
  });

  it("countCompletedCourses counts distinct completed courses in one query", async () => {
    fake.rows.push([{ n: 5 }]);

    await expect(countCompletedCourses(ORG)).resolves.toBe(5);
    expect(fake.queries).toHaveLength(1);
    expect(fake.queries[0].sql).toMatch(/count\(distinct "course_id"\)/i);
    expect(fake.queries[0].params).toEqual([ORG]);
  });

  it("countCompletedCourses returns 0 when result is empty", async () => {
    fake.rows.push([]);
    await expect(countCompletedCourses(ORG)).resolves.toBe(0);
  });

  it("createCourse checks member role, rejects non-member with 0 queries, handles conflicts, and audits", async () => {
    fake.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("NO_MEMBERSHIP", "Bukan anggota"),
    );

    await expect(
      createCourse(USER, ORG, { title: "Kursus A" }),
    ).rejects.toThrow(OrgScopeError);
    expect(fake.queries).toHaveLength(0);

    fake.rows.push([]);
    await expect(
      createCourse(USER, ORG, { title: "Kursus A" }),
    ).rejects.toThrow("Kursus dengan judul itu sudah ada.");
    expect(fake.recordAudit).not.toHaveBeenCalled();

    const created = {
      id: COURSE_1,
      orgId: ORG,
      title: "Kursus B",
      description: "Desc",
      createdBy: USER,
      createdAt: new Date(),
    };
    fake.rows.push([created]);
    await expect(
      createCourse(USER, ORG, { title: "Kursus B", description: "Desc" }),
    ).resolves.toEqual(created);
    expect(fake.requireOrgRole).toHaveBeenCalledWith(USER, ORG, "member");
    expect(fake.recordAudit).toHaveBeenCalledWith({
      orgId: ORG,
      userId: USER,
      action: "lms.course.create",
      entity: "course",
      entityId: COURSE_1,
    });
  });

  it("addMaterial verifies course exists in org, inserts material, and audits", async () => {
    fake.rows.push([]);
    await expect(
      addMaterial(USER, ORG, {
        courseId: COURSE_1,
        title: "Bab 1",
        content: "Isi",
      }),
    ).rejects.toThrow(NotFoundError);
    expect(fake.queries).toHaveLength(1);
    expect(fake.recordAudit).not.toHaveBeenCalled();

    const mat = {
      id: "mat-1",
      orgId: ORG,
      courseId: COURSE_1,
      title: "Bab 1",
      content: "Isi",
      createdAt: new Date(),
    };
    fake.rows.push([{ id: COURSE_1 }], [mat]);
    await expect(
      addMaterial(USER, ORG, {
        courseId: COURSE_1,
        title: "Bab 1",
        content: "Isi",
      }),
    ).resolves.toEqual(mat);
    expect(fake.recordAudit).toHaveBeenCalledWith({
      orgId: ORG,
      userId: USER,
      action: "lms.material.create",
      entity: "course_material",
      entityId: "mat-1",
    });
  });

  it("completeCourse verifies course in org, is idempotent, and audits only new completion", async () => {
    fake.rows.push([]);
    await expect(completeCourse(USER, ORG, COURSE_1)).rejects.toThrow(
      NotFoundError,
    );

    // First completion: inserted -> audited.
    fake.rows.push([{ id: COURSE_1 }], [{ id: "comp-1" }]);
    await completeCourse(USER, ORG, COURSE_1);
    expect(fake.recordAudit).toHaveBeenCalledTimes(1);
    expect(fake.recordAudit).toHaveBeenCalledWith({
      orgId: ORG,
      userId: USER,
      action: "lms.course.complete",
      entity: "course_completion",
      entityId: COURSE_1,
    });

    // Duplicate completion: onConflictDoNothing returns [] -> no second audit.
    fake.recordAudit.mockClear();
    fake.rows.push([{ id: COURSE_1 }], []);
    await completeCourse(USER, ORG, COURSE_1);
    expect(fake.recordAudit).not.toHaveBeenCalled();
  });
});
