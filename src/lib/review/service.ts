import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  orgMemberships,
  reviewAssignments,
  reviewForms,
  reviewPeriods,
  reviewResponses,
  users,
  type ReviewAssignment,
  type ReviewForm,
  type ReviewFormField,
  type ReviewPeriod,
  type ReviewResponse,
} from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { aggregate360 } from "./aggregate";
import { validateAnswers, validateFieldDefs } from "./validate";

export { validateFieldDefs } from "./validate";

/**
 * Layanan Review 360. Semua mutasi org-scoped, guard role, audit, dan
 * read-modify-write dalam satu transaksi (pola accounting/service.ts).
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  await requireOrgRole(userId, orgId, "member");
  const invalid = validateFieldDefs(input.fields);
  if (invalid) throw new Error(invalid);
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
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    const [form] = await tx
      .select()
      .from(reviewForms)
      .where(and(eq(reviewForms.id, id), eq(reviewForms.orgId, orgId)))
      .limit(1)
      .for("update");
    if (!form) throw new NotFoundError("Form tidak ditemukan.");
    if (form.status !== "draft")
      throw new Error("Hanya form draft yang bisa diubah.");
    if (input.fields) {
      const invalid = validateFieldDefs(input.fields);
      if (invalid) throw new Error(invalid);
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
  await requireOrgRole(userId, orgId, "member");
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
      throw new Error("Form sudah ditutup, tidak bisa dipublish ulang.");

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
  await requireOrgRole(userId, orgId, "member");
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

/**
 * Token ?a= valid hanya jika assignment-nya terikat ke form+org yang sama
 * (assignment -> period -> form). UUID tak valid langsung false (tanpa
 * query, cegah PG 22P02). Dipakai /r/[slug] + /f/[slug] agar slug
 * tebak-tebakan (slugify judul) tidak membocorkan form lintas-org.
 */
export async function verifyAssignmentToken(
  assignmentId: string,
  formId: string,
  orgId: string,
): Promise<boolean> {
  if (!UUID_RE.test(assignmentId)) return false;
  const [row] = await db
    .select({ id: reviewAssignments.id })
    .from(reviewAssignments)
    .innerJoin(
      reviewPeriods,
      and(
        eq(reviewPeriods.id, reviewAssignments.periodId),
        eq(reviewPeriods.orgId, reviewAssignments.orgId),
      ),
    )
    .where(
      and(
        eq(reviewAssignments.id, assignmentId),
        eq(reviewAssignments.orgId, orgId),
        eq(reviewPeriods.formId, formId),
      ),
    )
    .limit(1);
  return !!row;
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
  const dt = m ? new Date(`${v}T00:00:00Z`) : null;
  const real =
    !!m &&
    !!dt &&
    !Number.isNaN(dt.getTime()) &&
    dt.toISOString().slice(0, 10) === v;
  if (!real) {
    throw new Error(`Tanggal ${label} tidak valid (pakai YYYY-MM-DD).`);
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
  await requireOrgRole(userId, orgId, "member");
  const title = input.title.trim();
  if (!title) throw new Error("Judul periode wajib diisi.");
  const startDate = normalizeReviewDate(input.startDate, "mulai");
  const endDate = normalizeReviewDate(input.endDate, "selesai");
  if (startDate && endDate && startDate > endDate) {
    throw new Error("Tanggal selesai harus sama atau setelah tanggal mulai.");
  }
  // Atomik: cek form aktif + insert dalam satu transaksi (lock org lalu
  // lock row form — urutan sama di seluruh mutasi review untuk cegah AB-BA
  // deadlock).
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
      throw new Error("Periode hanya bisa memakai form aktif.");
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
  await requireOrgRole(userId, orgId, "member");
  if (pairs.length === 0) throw new Error("Daftar penilai kosong.");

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
      throw new Error("Periode sudah ditutup, tidak bisa menambah assignment.");

    // Semua penilai + yang dinilai wajib anggota organisasi ini — cegah
    // assignment lintas organisasi.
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
 * Inti submit penilaian bersama untuk jalur internal maupun tautan publik:
 * lock assignment -> cek kepemilikan/status -> lock periode -> validasi
 * jawaban -> insert response -> flip status -> audit (khusus internal).
 */
async function submitAssignmentInTx(
  tx: Tx,
  params: {
    orgId: string;
    assignmentId: string;
    answers: Record<string, unknown>;
    submittedByUserId: string | null;
    expectedForm?: ReviewForm;
  },
): Promise<ReviewResponse> {
  const { orgId, assignmentId, answers, submittedByUserId, expectedForm } =
    params;
  const isPublic = submittedByUserId === null;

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
  if (!assignment) {
    throw new NotFoundError(
      isPublic ? "Tautan tidak valid." : "Assignment tidak ditemukan.",
    );
  }
  if (!isPublic && assignment.reviewerUserId !== submittedByUserId) {
    throw new NotFoundError("Assignment tidak ditemukan.");
  }
  if (assignment.status === "submitted") {
    throw new Error(
      isPublic
        ? "Penilaian untuk tautan ini sudah pernah dikirim."
        : "Anda sudah mengirim penilaian untuk orang ini.",
    );
  }

  const [period] = await tx
    .select()
    .from(reviewPeriods)
    .where(eq(reviewPeriods.id, assignment.periodId))
    .limit(1)
    .for("update");
  if (!period || period.status !== "open") {
    throw new Error("Periode penilaian sudah ditutup.");
  }
  // Assignment wajib milik periode form ini — cegah tautan publik form A
  // mengisi assignment periode form B di organisasi yang sama.
  if (expectedForm && period.formId !== expectedForm.id) {
    throw new NotFoundError("Tautan tidak valid.");
  }

  const form =
    expectedForm ??
    (
      await tx
        .select()
        .from(reviewForms)
        .where(eq(reviewForms.id, period.formId))
        .limit(1)
    )[0];
  if (!form) throw new NotFoundError("Form tidak ditemukan.");

  const errors = validateAnswers(form.fields, answers);
  if (Object.keys(errors).length > 0) {
    throw new Error(Object.values(errors).join(" "));
  }

  const [response] = await tx
    .insert(reviewResponses)
    .values({
      orgId,
      assignmentId,
      answers,
      ...(isPublic ? {} : { submittedByUserId }),
    })
    .returning();
  await tx
    .update(reviewAssignments)
    .set({ status: "submitted" })
    .where(eq(reviewAssignments.id, assignmentId));
  if (!isPublic) {
    await recordAudit(
      {
        orgId,
        userId: submittedByUserId,
        action: "review.response.submit",
        entity: "review_assignment",
        entityId: assignmentId,
      },
      tx,
    );
  }
  return response;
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
    return submitAssignmentInTx(tx, {
      orgId,
      assignmentId,
      answers,
      submittedByUserId: userId,
    });
  });
}

/**
 * Submit publik lewat slug: tanpa login, konteks = slug form aktif +
 * assignmentId dari tautan yang dibagikan. unique(assignment_id) + flip
 * status menjamin satu kali.
 *
 * Urutan lock konsisten (cegah AB-BA deadlock dengan createPeriod): baca
 * orgId form tanpa FOR UPDATE, ambil advisory lock `review:<orgId>`, lalu
 * lock row `review_forms FOR UPDATE`.
 */
export async function submitPublicResponse(
  slug: string,
  assignmentId: string,
  answers: Record<string, unknown>,
): Promise<ReviewResponse> {
  return db.transaction(async (tx) => {
    const [lookup] = await tx
      .select({ orgId: reviewForms.orgId })
      .from(reviewForms)
      .where(eq(reviewForms.slug, slug))
      .limit(1);
    if (!lookup)
      throw new NotFoundError("Form tidak ditemukan atau sudah ditutup.");

    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`review:${lookup.orgId}`}))`,
    );

    const [form] = await tx
      .select()
      .from(reviewForms)
      .where(
        and(eq(reviewForms.slug, slug), eq(reviewForms.orgId, lookup.orgId)),
      )
      .limit(1)
      .for("update");
    if (!form || form.status !== "active")
      throw new NotFoundError("Form tidak ditemukan atau sudah ditutup.");

    return submitAssignmentInTx(tx, {
      orgId: form.orgId,
      assignmentId,
      answers,
      submittedByUserId: null,
      expectedForm: form,
    });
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
  await requireOrgRole(userId, orgId, "member");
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
    const results = Object.fromEntries(
      aggregate360(rows, numericKeys.size > 0 ? numericKeys : undefined),
    );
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

// Compatibility re-exports until Wave 2 migrates dashboard/laporan/lms/pelatihan + test mocks.
export { listAnnouncements } from "@/lib/announcements/service";
export {
  listCompletions,
  listCourses,
  listMaterials,
} from "@/lib/lms/service";
