"use server";

import { revalidatePath } from "next/cache";
import {
  mapActionError,
  runAction,
  type ActionResult,
} from "@/lib/action-gate";
import { isUuid } from "@/lib/org-scope";
import { checkPublicThrottle } from "@/lib/rate-limit";
import {
  assignReviewers,
  closeForm,
  closePeriod,
  createForm,
  createPeriod,
  publishForm,
  submitPublicResponse,
  submitResponse,
  updateForm,
} from "@/lib/review/service";
import { parseFieldsJson } from "@/lib/review/validate";
import { ValidationError } from "@/lib/safe-redirect-error";

export type { ActionResult };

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

// ---------------- Forms ----------------

export async function createFormAction(
  formData: FormData,
): Promise<ActionResult> {
  const title = String(formData.get("title") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim() || null;
  const rawFields = String(formData.get("fields") ?? "[]");
  return runAction(
    { scope: "penilaian", revalidate: "/penilaian" },
    async ({ userId, orgId }) => {
      if (!title) throw new ValidationError("Judul form wajib diisi.");
      const fields = parseFieldsJson(rawFields);
      if (!fields) throw new ValidationError("Definisi field tidak valid.");
      await createForm(userId, orgId, { title, description, fields });
    },
  );
}

export async function updateFormAction(
  formData: FormData,
): Promise<ActionResult> {
  const id = String(formData.get("id") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim() || null;
  const rawFields = String(formData.get("fields") ?? "[]");
  return runAction(
    { scope: "penilaian", revalidate: "/penilaian" },
    async ({ userId, orgId }) => {
      const fields = parseFieldsJson(rawFields);
      if (!fields) throw new ValidationError("Definisi field tidak valid.");
      await updateForm(userId, orgId, id, {
        title,
        description,
        fields,
      });
    },
  );
}

export async function publishFormAction(
  formData: FormData,
): Promise<ActionResult> {
  const id = String(formData.get("id") ?? "");
  return runAction(
    { scope: "penilaian", revalidate: "/penilaian" },
    async ({ userId, orgId }) => {
      await publishForm(userId, orgId, id);
      return { message: "Form dipublish." };
    },
  );
}

export async function closeFormAction(
  formData: FormData,
): Promise<ActionResult> {
  const id = String(formData.get("id") ?? "");
  return runAction(
    { scope: "penilaian", revalidate: "/penilaian" },
    async ({ userId, orgId }) => {
      await closeForm(userId, orgId, id);
      return { message: "Form ditutup." };
    },
  );
}

// ---------------- Periods + assignments + responses ----------------

export async function createPeriodAction(
  formData: FormData,
): Promise<ActionResult> {
  const formId = String(formData.get("formId") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const startDate = String(formData.get("startDate") ?? "").trim() || null;
  const endDate = String(formData.get("endDate") ?? "").trim() || null;
  return runAction(
    { scope: "penilaian", revalidate: "/penilaian" },
    async ({ userId, orgId }) => {
      await createPeriod(userId, orgId, {
        formId,
        title,
        startDate,
        endDate,
      });
    },
  );
}

/**
 * Auto-assign 360: pasangan dikirim sebagai JSON
 * [{revieweeUserId, reviewerUserId, relation}].
 */
export async function assignReviewersAction(
  formData: FormData,
): Promise<ActionResult> {
  const periodId = String(formData.get("periodId") ?? "");
  const rawPairs = String(formData.get("pairs") ?? "[]");
  return runAction(
    { scope: "penilaian", revalidate: "/penilaian" },
    async ({ userId, orgId }) => {
      const pairs = parsePairs(rawPairs);
      await assignReviewers(userId, orgId, periodId, pairs);
      return { message: "Assignment dibuat." };
    },
  );
}

/** Jawaban dikirim sebagai JSON; divalidasi dulu sebelum insert. */
export async function submitResponseAction(
  formData: FormData,
): Promise<ActionResult> {
  const assignmentId = String(formData.get("assignmentId") ?? "");
  const rawAnswers = String(formData.get("answers") ?? "{}");
  return runAction(
    { scope: "penilaian", revalidate: "/penilaian" },
    async ({ userId, orgId }) => {
      let answers: Record<string, unknown>;
      try {
        answers = JSON.parse(rawAnswers) as Record<string, unknown>;
      } catch {
        throw new ValidationError("Format jawaban tidak valid.");
      }
      await submitResponse(userId, orgId, assignmentId, answers);
      return { message: "Penilaian terkirim." };
    },
  );
}

export async function closePeriodAction(
  formData: FormData,
): Promise<ActionResult> {
  const id = String(formData.get("id") ?? "");
  return runAction(
    { scope: "penilaian", revalidate: "/penilaian" },
    async ({ userId, orgId }) => {
      await closePeriod(userId, orgId, id);
      return { message: "Periode ditutup, hasil diagregasi." };
    },
  );
}

/**
 * Submit publik lewat slug + token assignment (tanpa login). Link dibagikan
 * per penilai; unique(assignment_id) di DB membatasi satu kali.
 */
export async function submitPublicResponseAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const slug = String(formData.get("slug") ?? "");
    const assignmentId = String(formData.get("assignmentId") ?? "");
    // Tanpa assignment tak ada DB yang disentuh — tolak sebelum throttle
    // (cubic pr10 r2: jangan bakar budget untuk request tanpa token).
    // Format UUID divalidasi di sini (cubic pr10 r4): nilai malformed
    // tidak boleh mencapai query DB dan membocorkan error PG mentah.
    if (!slug || !isUuid(assignmentId)) {
      return { ok: false, error: "Tautan tidak valid." };
    }
    // Submit publik tanpa login: throttle per requester per form +
    // backstop global per form (cubic pr10 penilaian:236) — kunci
    // assignmentId saja bisa diputar penyerang. Flood anonim tak boleh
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
    let answers: Record<string, unknown>;
    try {
      answers = JSON.parse(
        String(formData.get("answers") ?? "{}"),
      ) as Record<string, unknown>;
    } catch {
      throw new ValidationError("Format jawaban tidak valid.");
    }
    await submitPublicResponse(slug, assignmentId, answers);
  } catch (error) {
    return mapActionError(error, "penilaian");
  }
  revalidatePath("/penilaian");
  return { ok: true, message: "Terima kasih, penilaian terkirim." };
}
