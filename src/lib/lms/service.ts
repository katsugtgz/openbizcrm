import { and, asc, countDistinct, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  courseCompletions,
  courseMaterials,
  courses,
  type Course,
  type CourseMaterial,
} from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";

/**
 * Layanan LMS: kursus, materi pembelajaran, dan penyelesaian per organisasi.
 */

export type CourseWithMaterials = Course & { materials: CourseMaterial[] };

/** Buat kursus baru di organisasi; judul unik per org. */
export async function createCourse(
  userId: string,
  orgId: string,
  input: { title: string; description?: string | null },
) {
  await requireOrgRole(userId, orgId, "member");
  const [row] = await db
    .insert(courses)
    .values({
      orgId,
      title: input.title,
      description: input.description ?? null,
      createdBy: userId,
    })
    .onConflictDoNothing({ target: [courses.orgId, courses.title] })
    .returning();
  if (!row) throw new Error("Kursus dengan judul itu sudah ada.");
  await recordAudit({
    orgId,
    userId,
    action: "lms.course.create",
    entity: "course",
    entityId: row.id,
  });
  return row;
}

/** Tambah materi pada kursus di organisasi yang sama. */
export async function addMaterial(
  userId: string,
  orgId: string,
  input: { courseId: string; title: string; content: string },
) {
  await requireOrgRole(userId, orgId, "member");
  const [course] = await db
    .select({ id: courses.id })
    .from(courses)
    .where(and(eq(courses.id, input.courseId), eq(courses.orgId, orgId)))
    .limit(1);
  if (!course) throw new NotFoundError("Kursus tidak ditemukan.");
  const [row] = await db
    .insert(courseMaterials)
    .values({
      orgId,
      courseId: input.courseId,
      title: input.title,
      content: input.content,
    })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "lms.material.create",
    entity: "course_material",
    entityId: row.id,
  });
  return row;
}

/** Satu penyelesaian per (org, kursus, user); idempoten. */
export async function completeCourse(
  userId: string,
  orgId: string,
  courseId: string,
) {
  await requireOrgRole(userId, orgId, "member");
  const [course] = await db
    .select({ id: courses.id })
    .from(courses)
    .where(and(eq(courses.id, courseId), eq(courses.orgId, orgId)))
    .limit(1);
  if (!course) throw new NotFoundError("Kursus tidak ditemukan.");
  const inserted = await db
    .insert(courseCompletions)
    .values({ orgId, courseId, userId })
    .onConflictDoNothing({
      target: [
        courseCompletions.orgId,
        courseCompletions.courseId,
        courseCompletions.userId,
      ],
    })
    .returning();
  if (inserted.length > 0) {
    await recordAudit({
      orgId,
      userId,
      action: "lms.course.complete",
      entity: "course_completion",
      entityId: courseId,
    });
  }
}

/** Daftar kursus organisasi, urut terbaru. */
export async function listCourses(orgId: string) {
  return db
    .select()
    .from(courses)
    .where(eq(courses.orgId, orgId))
    .orderBy(desc(courses.createdAt));
}

/** Daftar materi milik satu kursus di organisasi. */
export async function listMaterials(orgId: string, courseId: string) {
  const [course] = await db
    .select({ id: courses.id })
    .from(courses)
    .where(and(eq(courses.id, courseId), eq(courses.orgId, orgId)))
    .limit(1);
  if (!course) throw new NotFoundError("Kursus tidak ditemukan.");
  return db
    .select()
    .from(courseMaterials)
    .where(
      and(
        eq(courseMaterials.orgId, orgId),
        eq(courseMaterials.courseId, courseId),
      ),
    )
    .orderBy(asc(courseMaterials.createdAt));
}

/** Daftar kursus beserta seluruh materinya dalam 2 query (tanpa N+1). */
export async function listCoursesWithMaterials(
  orgId: string,
): Promise<CourseWithMaterials[]> {
  const courseRows = await listCourses(orgId);
  if (courseRows.length === 0) return [];
  const materials = await db
    .select()
    .from(courseMaterials)
    .where(
      and(
        eq(courseMaterials.orgId, orgId),
        inArray(
          courseMaterials.courseId,
          courseRows.map((c) => c.id),
        ),
      ),
    )
    .orderBy(asc(courseMaterials.createdAt));
  const byCourse = new Map<string, CourseMaterial[]>();
  for (const m of materials) {
    const existing = byCourse.get(m.courseId);
    if (existing) existing.push(m);
    else byCourse.set(m.courseId, [m]);
  }
  return courseRows.map((c) => ({
    ...c,
    materials: byCourse.get(c.id) ?? [],
  }));
}

/** Daftar penyelesaian kursus milik satu pengguna di organisasi. */
export async function listCompletions(orgId: string, userId: string) {
  return db
    .select()
    .from(courseCompletions)
    .where(
      and(
        eq(courseCompletions.orgId, orgId),
        eq(courseCompletions.userId, userId),
      ),
    );
}

/** Hitung kursus unik yang pernah diselesaikan di organisasi. */
export async function countCompletedCourses(orgId: string): Promise<number> {
  const [row] = await db
    .select({ n: countDistinct(courseCompletions.courseId) })
    .from(courseCompletions)
    .where(eq(courseCompletions.orgId, orgId));
  return Number(row?.n ?? 0);
}
