"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import {
  addMaterial,
  assignReviewers,
  closeForm,
  closePeriod,
  completeCourse,
  createAnnouncement,
  createCourse,
  createForm,
  createPeriod,
  publishForm,
  submitResponse,
  updateForm,
} from "@/lib/review/service";
import { parseFieldsJson as parseFieldsJsonLib } from "@/lib/review/fields";
import { checkPublicThrottle } from "@/app/r/[slug]/guard";
import { isUuid } from "@/app/api/_lib/guards";
import { assertISODate } from "@/lib/accounting/engine";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";

export interface ActionResult {
  ok: boolean;
  error?: string;
  message?: string;
}

/** Auth boundary: WorkOS session IDs -> internal UUIDs (pola crm/actions.ts). */
async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) throw new ValidationError("Tidak ada organisasi aktif.");
  return { user, ...ids };
}

function fail(error: unknown): ActionResult {
  return {
    ok: false,
    error: safeActionError(error, "Gagal."),
  };
}

/**
 * Definisi field dikirim sebagai JSON string dari form (dinamis). Seluruh
 * definisi ditolak bila SATU item pun gagal shape check (cubic
 * penilaian/actions.ts:50) — lihat src/lib/review/fields.ts.
 */
const parseFieldsJson = (raw: string) => parseFieldsJsonLib(raw);

const RELATIONS = new Set(["peer", "subordinate", "self", "supervisor"]);

/**
 * Shape-check pasangan assign 360 sebelum ke service: array berisi
 * {revieweeUserId, reviewerUserId} UUID + relation allowlist. Tanpa ini
 * JSON liar jadi TypeError (bukan array) atau error enum/uuid PG.
 */
function parsePairs(raw: string): Parameters<typeof assignReviewers>[3] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError("Data penilai tidak valid.");
  }
  if (!Array.isArray(parsed)) {
    throw new ValidationError("Data penilai tidak valid.");
  }
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) {
      throw new ValidationError("Data penilai tidak valid.");
    }
    const { revieweeUserId, reviewerUserId, relation } = item as Record<
      string,
      unknown
    >;
    if (
      typeof revieweeUserId !== "string" ||
      !isUuid(revieweeUserId) ||
      typeof reviewerUserId !== "string" ||
      !isUuid(reviewerUserId) ||
      typeof relation !== "string" ||
      !RELATIONS.has(relation)
    ) {
      throw new ValidationError("Data penilai tidak valid.");
    }
  }
  return parsed as Parameters<typeof assignReviewers>[3];
}

function parseAnswersJson(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError("Format jawaban tidak valid.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError("Format jawaban tidak valid.");
  }
  return parsed as Record<string, unknown>;
}

// ---------------- Forms ----------------

export async function createFormAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const title = String(formData.get("title") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim() || null;
  try {
    if (!title) throw new ValidationError("Judul form wajib diisi.");
    const fields = parseFieldsJson(String(formData.get("fields") ?? "[]"));
    if (!fields) throw new ValidationError("Definisi field tidak valid.");
    await createForm(userId, orgId, { title, description, fields });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/penilaian");
  return { ok: true };
}

export async function updateFormAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const id = String(formData.get("id") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim();
  try {
    if (!isUuid(id)) throw new ValidationError("Form tidak valid.");
    if (!title) throw new ValidationError("Judul form wajib diisi.");
    const fields = parseFieldsJson(String(formData.get("fields") ?? "[]"));
    if (!fields) throw new ValidationError("Definisi field tidak valid.");
    await updateForm(userId, orgId, id, {
      title,
      description: String(formData.get("description") ?? "").trim() || null,
      fields,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/penilaian");
  return { ok: true };
}

export async function publishFormAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const id = String(formData.get("id") ?? "").trim();
  try {
    if (!isUuid(id)) throw new ValidationError("Form tidak valid.");
    await publishForm(userId, orgId, id);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/penilaian");
  return { ok: true, message: "Form dipublish." };
}

export async function closeFormAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const id = String(formData.get("id") ?? "").trim();
  try {
    if (!isUuid(id)) throw new ValidationError("Form tidak valid.");
    await closeForm(userId, orgId, id);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/penilaian");
  return { ok: true, message: "Form ditutup." };
}

// ---------------- Periods + assignments + responses ----------------

export async function createPeriodAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const formId = String(formData.get("formId") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim();
  const startDate = String(formData.get("startDate") ?? "").trim() || null;
  const endDate = String(formData.get("endDate") ?? "").trim() || null;
  try {
    if (!isUuid(formId)) throw new ValidationError("Form tidak valid.");
    if (!title) throw new ValidationError("Judul periode wajib diisi.");
    if (startDate) assertISODate(startDate, "Tanggal mulai");
    if (endDate) assertISODate(endDate, "Tanggal selesai");
    if (startDate && endDate && endDate < startDate) {
      throw new ValidationError(
        "Tanggal selesai harus sama atau setelah tanggal mulai.",
      );
    }
    await createPeriod(userId, orgId, {
      formId,
      title,
      startDate,
      endDate,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/penilaian");
  return { ok: true };
}

/**
 * Auto-assign 360: pasangan dikirim sebagai JSON
 * [{revieweeUserId, reviewerUserId, relation}].
 */
export async function assignReviewersAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    const periodId = String(formData.get("periodId") ?? "").trim();
    if (!isUuid(periodId)) throw new ValidationError("Periode tidak valid.");
    const pairs = parsePairs(String(formData.get("pairs") ?? "[]"));
    if (pairs.length === 0) {
      throw new ValidationError("Daftar penilai kosong.");
    }
    await assignReviewers(userId, orgId, periodId, pairs);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/penilaian");
  return { ok: true, message: "Assignment dibuat." };
}

/** Jawaban dikirim sebagai JSON; divalidasi dulu sebelum insert. */
export async function submitResponseAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    const assignmentId = String(formData.get("assignmentId") ?? "").trim();
    if (!isUuid(assignmentId)) {
      throw new ValidationError("Assignment tidak valid.");
    }
    const answers = parseAnswersJson(String(formData.get("answers") ?? "{}"));
    await submitResponse(userId, orgId, assignmentId, answers);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/penilaian");
  return { ok: true, message: "Penilaian terkirim." };
}

export async function closePeriodAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const id = String(formData.get("id") ?? "").trim();
  try {
    if (!isUuid(id)) throw new ValidationError("Periode tidak valid.");
    await closePeriod(userId, orgId, id);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/penilaian");
  return { ok: true, message: "Periode ditutup, hasil diagregasi." };
}

/**
 * Submit publik lewat slug + publicToken assignment (tanpa login). Link
 * dibagikan per penilai (?a=<publicToken>); unique(assignment_id) di DB
 * membatasi satu kali.
 */
export async function submitPublicResponseAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const slug = String(formData.get("slug") ?? "").trim();
    const token = String(formData.get("token") ?? "").trim();
    // Tanpa token tak ada DB yang disentuh — tolak sebelum throttle
    // (cubic pr10 r2: jangan bakar budget untuk request tanpa token).
    // Format UUID divalidasi di sini (cubic pr10 r4): nilai malformed
    // tidak boleh mencapai query DB dan membocorkan error PG mentah.
    if (!slug || !isUuid(token)) {
      return {
        ok: false,
        error: "Tautan penilaian tidak valid atau sudah tidak aktif.",
      };
    }
    // Submit publik tanpa login: throttle per requester per form +
    // backstop global per form (cubic pr10 penilaian:236) — kunci
    // token saja bisa diputar penyerang. Flood anonim tak boleh
    // membanjiri DB + revalidatePath.
    if (
      !(await checkPublicThrottle(
        `public-submit:${slug}`,
        10,
        `public-submit-global:${slug}`,
        100,
      ))
    ) {
      return { ok: false, error: "Terlalu banyak percobaan. Coba lagi." };
    }
    const { submitPublicResponse } = await import("@/lib/review/service");
    const answers = parseAnswersJson(String(formData.get("answers") ?? "{}"));
    await submitPublicResponse(slug, token, answers);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/penilaian");
  return { ok: true, message: "Terima kasih, penilaian terkirim." };
}

// ---------------- LMS + pengumuman ----------------

export async function createCourseAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const title = String(formData.get("title") ?? "").trim();
  try {
    if (!title) throw new ValidationError("Judul kursus wajib diisi.");
    await createCourse(userId, orgId, {
      title,
      description: String(formData.get("description") ?? "").trim() || null,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/pelatihan");
  return { ok: true };
}

export async function addMaterialAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const courseId = String(formData.get("courseId") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim();
  const content = String(formData.get("content") ?? "").trim();
  try {
    if (!isUuid(courseId)) throw new ValidationError("Kursus tidak valid.");
    if (!title || !content) {
      throw new ValidationError("Judul dan isi materi wajib diisi.");
    }
    await addMaterial(userId, orgId, {
      courseId,
      title,
      content,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/pelatihan");
  return { ok: true };
}

export async function completeCourseAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const courseId = String(formData.get("courseId") ?? "").trim();
  try {
    if (!isUuid(courseId)) throw new ValidationError("Kursus tidak valid.");
    await completeCourse(userId, orgId, courseId);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/pelatihan");
  return { ok: true, message: "Kursus ditandai selesai." };
}

export async function createAnnouncementAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const title = String(formData.get("title") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  try {
    if (!title || !body)
      throw new ValidationError("Judul dan isi pengumuman wajib diisi.");
    await createAnnouncement(userId, orgId, { title, body });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/pengumuman");
  return { ok: true };
}
