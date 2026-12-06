import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import {
  announcements,
  courseCompletions,
  employees,
  orgMemberships,
  organizations,
  courseMaterials,
  courses,
  reviewAssignments,
  reviewForms,
  reviewPeriods,
  reviewResponses,
  users,
  whatsappSessions,
  type ReviewFormField,
  type ReviewForm,
  type ReviewPeriod,
  type ReviewAssignment,
  type ReviewResponse,
} from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  ANNOUNCE_MAX_RECIPIENTS,
  notifyAnnouncement,
} from "@/lib/whatsapp/notify";
import { validateAnswers } from "./validate";
import { aggregate360 } from "./aggregate";

/**
 * Layanan Review 360. Semua mutasi org-scoped, guard role, audit, dan
 * read-modify-write dalam satu transaksi (pola accounting/service.ts).
 */

const FIELD_TYPES = ["text", "textarea", "number", "select", "checkbox"];

/** Validasi bentuk definisi field form (murni, dipakai create/update). */
export function validateFieldDefs(fields: ReviewFormField[]): string | null {
  if (!Array.isArray(fields)) return "Field harus berupa daftar.";
  const seen = new Set<string>();
  for (const f of fields) {
    if (!f.key || !/^[a-z0-9_]+$/i.test(f.key))
      return `Key field tidak valid: ${String(f.key)}`;
    if (seen.has(f.key)) return `Key field duplikat: ${f.key}`;
    seen.add(f.key);
    if (!FIELD_TYPES.includes(f.type))
      return `Tipe field tidak dikenal: ${String(f.type)}`;
    if (
      f.type === "select" &&
      (!Array.isArray(f.options) ||
        f.options.length === 0 ||
        f.options.some((o) => typeof o !== "string"))
    )
      return `Field select "${f.key}" wajib punya daftar opsi string.`;
  }
  return null;
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export async function createForm(
  userId: string,
  orgId: string,
  input: {
    title: string;
    description?: string | null;
    fields: ReviewFormField[];
  },
): Promise<ReviewForm> {
  // H17: Admin/owner-only 360 form creation.
  await requireOrgRole(userId, orgId, "admin");
  const invalid = validateFieldDefs(input.fields);
  if (invalid) throw new ValidationError(invalid);
  const [row] = await db
    .insert(reviewForms)
    .values({
      orgId,
      title: input.title,
      description: input.description ?? null,
      fields: input.fields,
      createdBy: userId,
    })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "review.form.create",
    entity: "review_form",
    entityId: row.id,
  });
  return row;
}

export async function updateForm(
  userId: string,
  orgId: string,
  id: string,
  input: Partial<{
    title: string;
    description: string | null;
    fields: ReviewFormField[];
  }>,
): Promise<ReviewForm> {
  // H17: Admin/owner-only 360 form mutation.
  await requireOrgRole(userId, orgId, "admin");
  return db.transaction(async (tx) => {
    const [form] = await tx
      .select()
      .from(reviewForms)
      .where(and(eq(reviewForms.id, id), eq(reviewForms.orgId, orgId)))
      .limit(1)
      .for("update");
    if (!form) throw new NotFoundError("Form tidak ditemukan.");
    if (form.status !== "draft")
      throw new ValidationError("Hanya form draft yang bisa diubah.");
    if (input.fields) {
      const invalid = validateFieldDefs(input.fields);
      if (invalid) throw new ValidationError(invalid);
    }
    const [row] = await tx
      .update(reviewForms)
      .set(input)
      .where(eq(reviewForms.id, id))
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "review.form.update",
        entity: "review_form",
        entityId: id,
        metadata: input as Record<string, unknown>,
      },
      tx,
    );
    return row;
  });
}

/**
 * draft -> active. Slug unik GLOBAL (halaman publik memakai slug polos);
 * alokasi dijaga lock global `review:slug` (bukan per-org) supaya dua org
 * tidak bisa mengklaim slug sama secara konkuren; bentrok ditambah sufiks
 * -2, -3, … di dalam transaksi.
 */
export async function publishForm(
  userId: string,
  orgId: string,
  id: string,
): Promise<ReviewForm> {
  // H17: Admin/owner-only 360 form publish.
  await requireOrgRole(userId, orgId, "admin");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${"review:slug"}))`,
    );
    const [form] = await tx
      .select()
      .from(reviewForms)
      .where(and(eq(reviewForms.id, id), eq(reviewForms.orgId, orgId)))
      .limit(1)
      .for("update");
    if (!form) throw new NotFoundError("Form tidak ditemukan.");
    if (form.status === "active") return form; // idempoten
    if (form.status === "closed")
      throw new ValidationError(
        "Form sudah ditutup, tidak bisa dipublish ulang.",
      );

    const base = slugify(form.title) || "form";
    let slug = base;
    for (let n = 2; ; n += 1) {
      const [taken] = await tx
        .select({ id: reviewForms.id })
        .from(reviewForms)
        .where(eq(reviewForms.slug, slug))
        .limit(1);
      if (!taken) break;
      slug = `${base}-${n}`;
    }
    const [row] = await tx
      .update(reviewForms)
      .set({ status: "active", slug })
      .where(eq(reviewForms.id, id))
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "review.form.publish",
        entity: "review_form",
        entityId: id,
        metadata: { slug },
      },
      tx,
    );
    return row;
  });
}

export async function closeForm(
  userId: string,
  orgId: string,
  id: string,
): Promise<ReviewForm> {
  // H17: Admin/owner-only 360 form close.
  await requireOrgRole(userId, orgId, "admin");
  return db.transaction(async (tx) => {
    const [form] = await tx
      .select()
      .from(reviewForms)
      .where(and(eq(reviewForms.id, id), eq(reviewForms.orgId, orgId)))
      .limit(1)
      .for("update");
    if (!form) throw new NotFoundError("Form tidak ditemukan.");
    // Optimistic: status diperiksa ulang di dalam tx; idempoten kalau sudah
    // closed.
    if (form.status === "closed") return form;
    const [row] = await tx
      .update(reviewForms)
      .set({ status: "closed" })
      .where(and(eq(reviewForms.id, id), eq(reviewForms.status, form.status)))
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "review.form.close",
        entity: "review_form",
        entityId: id,
      },
      tx,
    );
    return row ?? form;
  });
}

export async function listForms(orgId: string): Promise<ReviewForm[]> {
  return db
    .select()
    .from(reviewForms)
    .where(eq(reviewForms.orgId, orgId))
    .orderBy(desc(reviewForms.createdAt));
}

export async function getFormBySlug(slug: string): Promise<ReviewForm | null> {
  const [row] = await db
    .select()
    .from(reviewForms)
    .where(eq(reviewForms.slug, slug))
    .limit(1);
  return row ?? null;
}

const REVIEW_DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Normalisasi tanggal periode: kosong/null -> null; format + kalender valid. */
function normalizeReviewDate(
  value: string | null | undefined,
  label: "mulai" | "selesai",
): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  const m = REVIEW_DATE_RE.exec(v);
  const year = m ? Number(m[1]) : NaN;
  const dt =
    m && year >= 1900 && year <= 2100 ? new Date(`${v}T00:00:00Z`) : null;
  const real =
    !!m &&
    !!dt &&
    !Number.isNaN(dt.getTime()) &&
    dt.toISOString().slice(0, 10) === v;
  if (!real) {
    throw new ValidationError(
      label === "mulai"
        ? "Tanggal mulai tidak valid (pakai YYYY-MM-DD)."
        : "Tanggal selesai tidak valid (pakai YYYY-MM-DD).",
    );
  }
  return v;
}

// ---------------- Periods ----------------

export async function createPeriod(
  userId: string,
  orgId: string,
  input: {
    formId: string;
    title: string;
    startDate?: string | null;
    endDate?: string | null;
  },
): Promise<ReviewPeriod> {
  // H17: Admin/owner-only period creation.
  await requireOrgRole(userId, orgId, "admin");
  const title = input.title.trim();
  if (!title) throw new ValidationError("Judul periode wajib diisi.");
  const startDate = normalizeReviewDate(input.startDate, "mulai");
  const endDate = normalizeReviewDate(input.endDate, "selesai");
  if (startDate && endDate && startDate > endDate) {
    throw new ValidationError(
      "Tanggal selesai harus sama atau setelah tanggal mulai.",
    );
  }
  // Atomik: cek form aktif + insert dalam satu transaksi (lock org + row
  // form) supaya publish/close form tidak bisa menyelinap di antara cek
  // dan insert.
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`review:${orgId}`}))`,
    );
    const [form] = await tx
      .select()
      .from(reviewForms)
      .where(
        and(eq(reviewForms.id, input.formId), eq(reviewForms.orgId, orgId)),
      )
      .limit(1)
      .for("update");
    if (!form) throw new NotFoundError("Form tidak ditemukan.");
    if (form.status !== "active")
      throw new ValidationError("Periode hanya bisa memakai form aktif.");
    const [row] = await tx
      .insert(reviewPeriods)
      .values({
        orgId,
        formId: form.id,
        title,
        status: "open",
        startDate,
        endDate,
        createdBy: userId,
      })
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "review.period.create",
        entity: "review_period",
        entityId: row.id,
      },
      tx,
    );
    return row;
  });
}

export async function listPeriods(orgId: string): Promise<ReviewPeriod[]> {
  return db
    .select()
    .from(reviewPeriods)
    .where(eq(reviewPeriods.orgId, orgId))
    .orderBy(desc(reviewPeriods.createdAt));
}

/** Auto-assign: 2 penilai per reviewee (self + supervisor peer sederhana). */
export interface AutoAssignInput {
  /** Pasangan [revieweeUserId, reviewerUserId, relation]. */
  pairs: {
    revieweeUserId: string;
    reviewerUserId: string;
    relation: "peer" | "subordinate" | "self" | "supervisor";
  }[];
}

export async function assignReviewers(
  userId: string,
  orgId: string,
  periodId: string,
  pairs: AutoAssignInput["pairs"],
): Promise<ReviewAssignment[]> {
  // H17: Admin/owner-only reviewer assignment.
  await requireOrgRole(userId, orgId, "admin");
  if (pairs.length === 0) throw new ValidationError("Daftar penilai kosong.");

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`review:${orgId}`}))`,
    );
    // Cek ulang periode DI DALAM transaksi (lock baris): closePeriod
    // konkuren tidak bisa menyelinap di antara cek dan insert.
    const [period] = await tx
      .select()
      .from(reviewPeriods)
      .where(
        and(eq(reviewPeriods.id, periodId), eq(reviewPeriods.orgId, orgId)),
      )
      .limit(1)
      .for("update");
    if (!period) throw new NotFoundError("Periode tidak ditemukan.");
    if (period.status !== "open")
      throw new ValidationError(
        "Periode sudah ditutup, tidak bisa menambah assignment.",
      );

    // Semua penilai + yang dinilai wajib anggota AKTIF organisasi ini — cegah
    // assignment lintas organisasi maupun anggota yang sudah dicabut (H5).
    const participantIds = [
      ...new Set(pairs.flatMap((p) => [p.reviewerUserId, p.revieweeUserId])),
    ];
    const memberRows = await tx
      .select({ userId: orgMemberships.userId })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          inArray(orgMemberships.userId, participantIds),
          isNull(orgMemberships.revokedAt),
        ),
      );
    const memberSet = new Set(memberRows.map((m) => m.userId));
    for (const id of participantIds) {
      if (!memberSet.has(id))
        throw new NotFoundError(
          "Penilai/reviewee bukan anggota organisasi ini.",
        );
    }

    const rows = await tx
      .insert(reviewAssignments)
      .values(
        pairs.map((p) => ({
          orgId,
          periodId,
          reviewerUserId: p.reviewerUserId,
          revieweeUserId: p.revieweeUserId,
          relation: p.relation,
        })),
      )
      .onConflictDoNothing({
        target: [
          reviewAssignments.periodId,
          reviewAssignments.reviewerUserId,
          reviewAssignments.revieweeUserId,
        ],
      })
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "review.assignment.create",
        entity: "review_period",
        entityId: periodId,
        metadata: { count: rows.length },
      },
      tx,
    );
    return rows;
  });
}

export async function listMyAssignments(
  userId: string,
  orgId: string,
  periodId?: string,
): Promise<
  (ReviewAssignment & {
    revieweeName: string | null;
    fields: ReviewFormField[];
  })[]
> {
  await requireOrgRole(userId, orgId, "member");
  const conds = [
    eq(reviewAssignments.orgId, orgId),
    eq(reviewAssignments.reviewerUserId, userId),
  ];
  if (periodId) conds.push(eq(reviewAssignments.periodId, periodId));
  const rows = await db
    .select({
      assignment: reviewAssignments,
      revieweeName: users.name,
      fields: reviewForms.fields,
    })
    .from(reviewAssignments)
    .leftJoin(users, eq(users.id, reviewAssignments.revieweeUserId))
    .innerJoin(reviewPeriods, eq(reviewPeriods.id, reviewAssignments.periodId))
    .innerJoin(reviewForms, eq(reviewForms.id, reviewPeriods.formId))
    .where(and(...conds))
    .orderBy(desc(reviewAssignments.createdAt));
  return rows.map((r) => ({
    ...r.assignment,
    revieweeName: r.revieweeName,
    fields: r.fields,
  }));
}

/**
 * Submit satu respons per assignment. Double-submit ditolak: cek status
 * assignment di dalam transaksi + unique(assignment_id) di DB.
 */
export async function submitResponse(
  userId: string,
  orgId: string,
  assignmentId: string,
  answers: Record<string, unknown>,
): Promise<ReviewResponse> {
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`review:${orgId}`}))`,
    );
    const [assignment] = await tx
      .select()
      .from(reviewAssignments)
      .where(
        and(
          eq(reviewAssignments.id, assignmentId),
          eq(reviewAssignments.orgId, orgId),
        ),
      )
      .limit(1)
      .for("update");
    if (!assignment) throw new NotFoundError("Assignment tidak ditemukan.");
    if (assignment.reviewerUserId !== userId)
      throw new NotFoundError("Assignment tidak ditemukan.");
    if (assignment.status === "submitted")
      throw new ValidationError(
        "Anda sudah mengirim penilaian untuk orang ini.",
      );

    const [period] = await tx
      .select()
      .from(reviewPeriods)
      .where(eq(reviewPeriods.id, assignment.periodId))
      .limit(1);
    if (!period || period.status !== "open")
      throw new ValidationError("Periode penilaian sudah ditutup.");
    const [form] = await tx
      .select()
      .from(reviewForms)
      .where(eq(reviewForms.id, period.formId))
      .limit(1);
    const errors = validateAnswers(form.fields, answers);
    if (Object.keys(errors).length > 0) {
      throw new ValidationError(Object.values(errors).join(" "));
    }

    const [response] = await tx
      .insert(reviewResponses)
      .values({
        orgId,
        assignmentId,
        answers,
        submittedByUserId: userId,
      })
      .returning();
    await tx
      .update(reviewAssignments)
      .set({ status: "submitted" })
      .where(eq(reviewAssignments.id, assignmentId));
    await recordAudit(
      {
        orgId,
        userId,
        action: "review.response.submit",
        entity: "review_assignment",
        entityId: assignmentId,
      },
      tx,
    );
    return response;
  });
}

const PUBLIC_TOKEN_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function timingSafeUuidMatch(expected: string, actual: string): boolean {
  const bufA = Buffer.from(expected.toLowerCase(), "utf8");
  const bufB = Buffer.from(actual.toLowerCase(), "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

const INVALID_PUBLIC_LINK_MSG =
  "Tautan penilaian tidak valid atau sudah tidak aktif.";

/**
 * Submit publik lewat slug: tanpa login, konteks = slug form aktif +
 * publicToken dari tautan yang dibagikan (?a=<publicToken>). Tidak pernah
 * menerima assignment.id mentah (bughunt M3). unique(assignment_id) +
 * flip status menjamin satu kali.
 */
export async function submitPublicResponse(
  slug: string,
  publicToken: string,
  answers: Record<string, unknown>,
): Promise<ReviewResponse> {
  if (!PUBLIC_TOKEN_UUID_RE.test(publicToken)) {
    throw new NotFoundError(INVALID_PUBLIC_LINK_MSG);
  }

  // M39 & M40: Validate (publicToken, slug) BEFORE acquiring the org advisory
  // lock so invalid unauthenticated requests cannot enumerate active slugs or
  // cause org-wide lock contention.
  const [precheck] = await db
    .select({
      orgId: reviewForms.orgId,
      formId: reviewForms.id,
      formStatus: reviewForms.status,
      assignmentId: reviewAssignments.id,
      publicToken: reviewAssignments.publicToken,
    })
    .from(reviewAssignments)
    .innerJoin(
      reviewPeriods,
      and(
        eq(reviewPeriods.id, reviewAssignments.periodId),
        eq(reviewPeriods.orgId, reviewAssignments.orgId),
      ),
    )
    .innerJoin(
      reviewForms,
      and(
        eq(reviewForms.id, reviewPeriods.formId),
        eq(reviewForms.orgId, reviewPeriods.orgId),
      ),
    )
    .where(
      and(
        eq(reviewAssignments.publicToken, publicToken),
        eq(reviewForms.slug, slug),
      ),
    )
    .limit(1);

  if (
    !precheck ||
    precheck.formStatus !== "active" ||
    !timingSafeUuidMatch(precheck.publicToken, publicToken)
  ) {
    throw new NotFoundError(INVALID_PUBLIC_LINK_MSG);
  }

  // M40: Acquire org advisory lock FIRST (same order as createPeriod / closePeriod)
  // before locking reviewForms / reviewPeriods / reviewAssignments FOR UPDATE,
  // eliminating AB-BA deadlocks.
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`review:${precheck.orgId}`}))`,
    );

    const [form] = await tx
      .select()
      .from(reviewForms)
      .where(
        and(
          eq(reviewForms.id, precheck.formId),
          eq(reviewForms.orgId, precheck.orgId),
        ),
      )
      .limit(1)
      .for("update");
    if (!form || form.status !== "active" || form.slug !== slug) {
      throw new NotFoundError(INVALID_PUBLIC_LINK_MSG);
    }

    const [assignment] = await tx
      .select()
      .from(reviewAssignments)
      .where(
        and(
          eq(reviewAssignments.id, precheck.assignmentId),
          eq(reviewAssignments.orgId, form.orgId),
        ),
      )
      .limit(1)
      .for("update");
    if (
      !assignment ||
      !timingSafeUuidMatch(assignment.publicToken, publicToken)
    ) {
      throw new NotFoundError(INVALID_PUBLIC_LINK_MSG);
    }
    if (assignment.status === "submitted") {
      throw new ValidationError(
        "Penilaian untuk tautan ini sudah pernah dikirim.",
      );
    }

    const [period] = await tx
      .select()
      .from(reviewPeriods)
      .where(eq(reviewPeriods.id, assignment.periodId))
      .limit(1)
      .for("update");
    // Assignment wajib milik periode form ini — cegah tautan publik form A
    // mengisi assignment periode form B di organisasi yang sama.
    if (!period || period.formId !== form.id) {
      throw new NotFoundError(INVALID_PUBLIC_LINK_MSG);
    }
    if (period.status !== "open") {
      throw new ValidationError("Periode penilaian sudah ditutup.");
    }

    const errors = validateAnswers(form.fields, answers);
    if (Object.keys(errors).length > 0) {
      throw new ValidationError(Object.values(errors).join(" "));
    }

    const [response] = await tx
      .insert(reviewResponses)
      .values({ orgId: form.orgId, assignmentId: assignment.id, answers })
      .returning();
    await tx
      .update(reviewAssignments)
      .set({ status: "submitted" })
      .where(eq(reviewAssignments.id, assignment.id));
    return response;
  });
}

/**
 * Tutup periode: agregasi rata-rata per reviewee ditulis ke results.
 * draft->closed lewat status open; idempoten bila sudah closed.
 */
export async function closePeriod(
  userId: string,
  orgId: string,
  periodId: string,
): Promise<ReviewPeriod> {
  // H17: Admin/owner-only period close + aggregate computation.
  await requireOrgRole(userId, orgId, "admin");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`review:${orgId}`}))`,
    );
    const [period] = await tx
      .select()
      .from(reviewPeriods)
      .where(
        and(eq(reviewPeriods.id, periodId), eq(reviewPeriods.orgId, orgId)),
      )
      .limit(1)
      .for("update");
    if (!period) throw new NotFoundError("Periode tidak ditemukan.");
    if (period.status === "closed") return period; // idempoten

    // Agregasi hanya key field "number" dari form terkait — key tak dikenal
    // (mis. `fakeScore`) tidak boleh ikut memanipulasi hasil tersimpan.
    const [form] = await tx
      .select({ fields: reviewForms.fields })
      .from(reviewForms)
      .where(eq(reviewForms.id, period.formId))
      .limit(1);
    const numericKeys = new Set(
      (form?.fields ?? []).filter((f) => f.type === "number").map((f) => f.key),
    );

    const rows = await tx
      .select({
        revieweeUserId: reviewAssignments.revieweeUserId,
        answers: reviewResponses.answers,
      })
      .from(reviewAssignments)
      .innerJoin(
        reviewResponses,
        eq(reviewResponses.assignmentId, reviewAssignments.id),
      )
      .where(
        and(
          eq(reviewAssignments.periodId, periodId),
          eq(reviewAssignments.orgId, orgId),
        ),
      );
    // M41: Always enforce numericKeys allowlist even when form has 0 number fields.
    const results = Object.fromEntries(aggregate360(rows, numericKeys));
    const [updated] = await tx
      .update(reviewPeriods)
      .set({ status: "closed", results })
      .where(eq(reviewPeriods.id, periodId))
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "review.period.close",
        entity: "review_period",
        entityId: periodId,
        metadata: { reviews: rows.length },
      },
      tx,
    );
    return updated;
  });
}

// ---------------- LMS: kursus ----------------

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
  if (!row) throw new ValidationError("Kursus dengan judul itu sudah ada.");
  await recordAudit({
    orgId,
    userId,
    action: "lms.course.create",
    entity: "course",
    entityId: row.id,
  });
  return row;
}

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

export async function listCourses(orgId: string) {
  return db
    .select()
    .from(courses)
    .where(eq(courses.orgId, orgId))
    .orderBy(desc(courses.createdAt));
}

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
    .where(eq(courseMaterials.courseId, courseId))
    .orderBy(courseMaterials.createdAt);
}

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

// ---------------- Pengumuman ----------------

async function dispatchAnnouncementWhatsapp(
  userId: string,
  orgId: string,
  announcement: { id: string; title: string; body: string },
): Promise<void> {
  try {
    const [[org], [waSession]] = await Promise.all([
      db
        .select({
          name: organizations.name,
          waNotifyEnabled: organizations.waNotifyEnabled,
        })
        .from(organizations)
        .where(eq(organizations.id, orgId))
        .limit(1),
      db
        .select({ status: whatsappSessions.status })
        .from(whatsappSessions)
        .where(eq(whatsappSessions.orgId, orgId))
        .limit(1),
    ]);
    if (!org?.waNotifyEnabled || waSession?.status !== "connected") return;

    const recipients = await db
      .select({ phone: employees.phone })
      .from(employees)
      .where(
        and(
          eq(employees.orgId, orgId),
          // H18: Never broadcast company announcements to resigned/suspended staff.
          eq(employees.status, "active"),
          eq(employees.waNotifyOptIn, true),
          isNotNull(employees.phone),
        ),
      );
    const phones = recipients
      .map((r) => r.phone?.trim() ?? "")
      .filter((p) => p.length > 0);
    if (phones.length === 0) return;

    for (let i = 0; i < phones.length; i += ANNOUNCE_MAX_RECIPIENTS) {
      const chunk = phones.slice(i, i + ANNOUNCE_MAX_RECIPIENTS);
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- kirim chunk berurutan agar urutan FIFO outbox terjaga
        await notifyAnnouncement(userId, orgId, {
          phones: chunk,
          title: announcement.title,
          body: announcement.body,
          companyName: org.name,
          dedupePrefix: `ann:${announcement.id}`,
        });
      } catch (chunkErr) {
        console.warn("[announcement] WA notify chunk gagal:", chunkErr);
      }
    }
  } catch (err) {
    console.warn("[announcement] WA notify gagal (best-effort):", err);
  }
}

export async function createAnnouncement(
  userId: string,
  orgId: string,
  input: { title: string; body: string },
) {
  await requireOrgRole(userId, orgId, "admin");
  const [row] = await db
    .insert(announcements)
    .values({ orgId, title: input.title, body: input.body, createdBy: userId })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "announcement.create",
    entity: "announcement",
    entityId: row.id,
  });
  await dispatchAnnouncementWhatsapp(userId, orgId, row);
  return row;
}

export async function listAnnouncements(
  orgId: string,
  opts?: { limit?: number },
) {
  const query = db
    .select()
    .from(announcements)
    .where(eq(announcements.orgId, orgId))
    .orderBy(desc(announcements.createdAt));
  // Without a limit: the whole history, as before this option existed.
  return opts?.limit === undefined ? query : query.limit(opts.limit);
}

export async function listResponsesForPeriod(orgId: string, periodId: string) {
  return db
    .select({
      response: reviewResponses,
      assignment: reviewAssignments,
    })
    .from(reviewResponses)
    .innerJoin(
      reviewAssignments,
      eq(reviewAssignments.id, reviewResponses.assignmentId),
    )
    .where(
      and(
        eq(reviewResponses.orgId, orgId),
        eq(reviewAssignments.periodId, periodId),
      ),
    )
    .orderBy(desc(reviewResponses.submittedAt));
}
