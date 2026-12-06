import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  branches,
  departments,
  employees,
  jobCandidates,
  jobPostings,
} from "@/db/schema";
import { assertSafeAmount } from "@/lib/money";
import {
  assertInternalId,
  NotFoundError,
  requireOrgRole,
} from "@/lib/org-scope";
import { pgErrorParts } from "@/lib/db-errors";
import { ValidationError } from "@/lib/safe-redirect-error";
import { recordAudit } from "@/lib/repos/audit-repo";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { isUuid } from "@/app/api/_lib/guards";

// ---- Pure interfaces ----

export type JobPostingStatus = "open" | "closed";
export type CandidateStage =
  "applied" | "screening" | "interview" | "offer" | "hired" | "rejected";

export const RECRUITMENT_STAGE_TRANSITIONS: Record<
  CandidateStage,
  readonly CandidateStage[]
> = {
  applied: ["screening", "rejected"],
  screening: ["interview", "rejected"],
  interview: ["offer", "rejected"],
  offer: ["hired", "rejected"],
  hired: [],
  rejected: [],
};

const VALID_STAGES = new Set<string>(
  Object.keys(RECRUITMENT_STAGE_TRANSITIONS),
);
const VALID_TAX_STATUSES = new Set([
  "TK0",
  "TK1",
  "TK2",
  "TK3",
  "KI0",
  "KI1",
  "KI2",
  "KI3",
]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isCandidateStage(stage: string): stage is CandidateStage {
  return VALID_STAGES.has(stage);
}

export function canAdvanceCandidate(
  from: CandidateStage,
  to: CandidateStage,
): boolean {
  return RECRUITMENT_STAGE_TRANSITIONS[from].includes(to);
}

export function assertOnboardReady(stage: CandidateStage): void {
  if (stage !== "offer") {
    throw new ValidationError(
      "Kandidat hanya dapat di-onboard menjadi karyawan pada tahap Penawaran (offer).",
    );
  }
}

export function validateCandidateInput(input: {
  name: string;
  email: string;
  phone?: string | null;
  notes?: string | null;
}) {
  const name = input.name.trim();
  if (!name) {
    throw new ValidationError("Nama kandidat wajib diisi.");
  }
  if (name.length > 120) {
    throw new ValidationError("Nama kandidat maksimal 120 karakter.");
  }
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 200) {
    throw new ValidationError("Format email kandidat tidak valid.");
  }
  const phone = input.phone?.trim() || null;
  if (phone && phone.length > 32) {
    throw new ValidationError("Nomor telepon maksimal 32 karakter.");
  }
  const notes = input.notes?.trim() || null;
  if (notes && notes.length > 1000) {
    throw new ValidationError("Catatan maksimal 1000 karakter.");
  }
  return { name, email, phone, notes };
}

// ---- DB-backed interfaces ----

export interface JobPostingItem {
  id: string;
  orgId: string;
  title: string;
  departmentId: string | null;
  departmentName: string | null;
  branchId: string | null;
  branchName: string | null;
  status: JobPostingStatus;
  description: string | null;
  createdAt: Date;
}

export function parseInterviewAt(input: Date | string): Date {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      throw new ValidationError("Jadwal wawancara tidak valid.");
    }
    return input;
  }
  const trimmed = input.trim();
  // M35: Interpret naive HTML datetime-local values ("YYYY-MM-DDTHH:mm") as WIB (+07:00)
  // rather than UTC so UI-scheduled interviews are not shifted by +7 hours.
  const normalized =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(trimmed)
      ? `${trimmed}+07:00`
      : trimmed;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError("Jadwal wawancara tidak valid.");
  }
  return parsed;
}

export async function listJobPostings(
  orgId: string,
  opts?: { limit?: number },
): Promise<JobPostingItem[]> {
  assertInternalId("orgId", orgId);
  const limit = Math.min(Math.max(opts?.limit ?? 500, 1), 1000);
  return db
    .select({
      id: jobPostings.id,
      orgId: jobPostings.orgId,
      title: jobPostings.title,
      departmentId: jobPostings.departmentId,
      departmentName: departments.name,
      branchId: jobPostings.branchId,
      branchName: branches.name,
      status: jobPostings.status,
      description: jobPostings.description,
      createdAt: jobPostings.createdAt,
    })
    .from(jobPostings)
    .leftJoin(
      departments,
      and(
        eq(departments.id, jobPostings.departmentId),
        eq(departments.orgId, orgId),
      ),
    )
    .leftJoin(
      branches,
      and(eq(branches.id, jobPostings.branchId), eq(branches.orgId, orgId)),
    )
    .where(eq(jobPostings.orgId, orgId))
    .orderBy(desc(jobPostings.createdAt))
    .limit(limit);
}

export async function createJobPosting(
  actorId: string,
  orgId: string,
  input: {
    title: string;
    departmentId?: string | null;
    branchId?: string | null;
    description?: string | null;
  },
) {
  await requireOrgRole(actorId, orgId, "admin");
  const title = input.title.trim();
  if (!title) {
    throw new ValidationError("Judul lowongan wajib diisi.");
  }
  if (title.length > 150) {
    throw new ValidationError("Judul lowongan maksimal 150 karakter.");
  }
  const description = input.description?.trim() || null;
  if (description && description.length > 2000) {
    throw new ValidationError("Deskripsi lowongan maksimal 2000 karakter.");
  }

  const departmentId = input.departmentId?.trim() || null;
  const branchId = input.branchId?.trim() || null;

  if (departmentId) {
    if (!isUuid(departmentId)) {
      throw new ValidationError("ID departemen tidak valid.");
    }
    const [dept] = await db
      .select({ id: departments.id })
      .from(departments)
      .where(
        and(eq(departments.id, departmentId), eq(departments.orgId, orgId)),
      )
      .limit(1);
    if (!dept) throw new NotFoundError("Departemen tidak ditemukan.");
  }

  if (branchId) {
    if (!isUuid(branchId)) {
      throw new ValidationError("ID cabang tidak valid.");
    }
    const [branch] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.id, branchId), eq(branches.orgId, orgId)))
      .limit(1);
    if (!branch) throw new NotFoundError("Cabang tidak ditemukan.");
  }

  const [row] = await db
    .insert(jobPostings)
    .values({
      orgId,
      title,
      departmentId,
      branchId,
      status: "open",
      description,
    })
    .returning();

  await recordAudit({
    orgId,
    userId: actorId,
    action: "hrm.recruitment.job.create",
    entity: "job_posting",
    entityId: row.id,
    metadata: { title },
  });

  return row;
}

export async function setJobPostingStatus(
  actorId: string,
  orgId: string,
  jobId: string,
  status: JobPostingStatus,
) {
  await requireOrgRole(actorId, orgId, "admin");
  if (!isUuid(jobId)) {
    throw new ValidationError("ID lowongan tidak valid.");
  }
  if (status !== "open" && status !== "closed") {
    throw new ValidationError("Status lowongan tidak valid.");
  }
  const [updated] = await db
    .update(jobPostings)
    .set({ status })
    .where(and(eq(jobPostings.id, jobId), eq(jobPostings.orgId, orgId)))
    .returning();
  if (!updated) {
    throw new NotFoundError("Lowongan pekerjaan tidak ditemukan.");
  }
  await recordAudit({
    orgId,
    userId: actorId,
    action: `hrm.recruitment.job.${status}`,
    entity: "job_posting",
    entityId: updated.id,
  });
  return updated;
}

export async function closeJobPosting(
  actorId: string,
  orgId: string,
  jobId: string,
) {
  return setJobPostingStatus(actorId, orgId, jobId, "closed");
}

export interface JobCandidateItem {
  id: string;
  orgId: string;
  jobId: string;
  jobTitle: string;
  name: string;
  email: string;
  phone: string | null;
  stage: CandidateStage;
  interviewAt: Date | null;
  notes: string | null;
  employeeId: string | null;
  createdAt: Date;
}

export async function listCandidates(
  userId: string,
  orgId: string,
  jobId?: string,
  opts?: { limit?: number },
): Promise<JobCandidateItem[]> {
  // H16: Candidate PII (email, phone, HR notes, interview times) is HR/admin-only.
  await requireOrgRole(userId, orgId, "admin");
  const limit = Math.min(Math.max(opts?.limit ?? 500, 1), 1000);
  const conds = [eq(jobCandidates.orgId, orgId)];
  if (jobId) {
    if (!isUuid(jobId)) {
      throw new ValidationError("ID lowongan tidak valid.");
    }
    conds.push(eq(jobCandidates.jobId, jobId));
  }

  return db
    .select({
      id: jobCandidates.id,
      orgId: jobCandidates.orgId,
      jobId: jobCandidates.jobId,
      jobTitle: jobPostings.title,
      name: jobCandidates.name,
      email: jobCandidates.email,
      phone: jobCandidates.phone,
      stage: jobCandidates.stage,
      interviewAt: jobCandidates.interviewAt,
      notes: jobCandidates.notes,
      employeeId: jobCandidates.employeeId,
      createdAt: jobCandidates.createdAt,
    })
    .from(jobCandidates)
    .innerJoin(
      jobPostings,
      and(
        eq(jobPostings.id, jobCandidates.jobId),
        eq(jobPostings.orgId, orgId),
      ),
    )
    .where(and(...conds))
    .orderBy(desc(jobCandidates.createdAt))
    .limit(limit);
}

export async function addCandidate(
  actorId: string,
  orgId: string,
  input: {
    jobId: string;
    name: string;
    email: string;
    phone?: string | null;
    notes?: string | null;
  },
) {
  await requireOrgRole(actorId, orgId, "admin");
  if (!isUuid(input.jobId)) {
    throw new ValidationError("ID lowongan tidak valid.");
  }
  const validated = validateCandidateInput(input);

  const [job] = await db
    .select({ id: jobPostings.id, status: jobPostings.status })
    .from(jobPostings)
    .where(and(eq(jobPostings.id, input.jobId), eq(jobPostings.orgId, orgId)))
    .limit(1);
  if (!job) {
    throw new NotFoundError("Lowongan pekerjaan tidak ditemukan.");
  }
  if (job.status !== "open") {
    throw new ValidationError(
      "Lowongan sudah ditutup; tidak dapat menambah kandidat.",
    );
  }

  const [row] = await db
    .insert(jobCandidates)
    .values({
      orgId,
      jobId: input.jobId,
      name: validated.name,
      email: validated.email,
      phone: validated.phone,
      notes: validated.notes,
      stage: "applied",
    })
    .returning();

  await recordAudit({
    orgId,
    userId: actorId,
    action: "hrm.recruitment.candidate.add",
    entity: "job_candidate",
    entityId: row.id,
    metadata: { jobId: input.jobId, stage: "applied" },
  });

  return row;
}

export async function advanceCandidateStage(
  actorId: string,
  orgId: string,
  candidateId: string,
  nextStage: CandidateStage,
  meta?: { interviewAt?: Date | string | null; notes?: string | null },
) {
  await requireOrgRole(actorId, orgId, "admin");
  if (!isUuid(candidateId)) {
    throw new ValidationError("ID kandidat tidak valid.");
  }
  if (!isCandidateStage(nextStage)) {
    throw new ValidationError("Tahap kandidat tidak valid.");
  }
  // M34: Moving directly to "hired" without creating an employee record bricks
  // onboarding because assertOnboardReady requires stage === "offer".
  if (nextStage === "hired") {
    throw new ValidationError(
      "Gunakan fitur Onboard menjadi Karyawan untuk memindahkan kandidat ke tahap Diterima.",
    );
  }

  let interviewAt: Date | null | undefined = undefined;
  if (meta?.interviewAt !== undefined) {
    if (meta.interviewAt === null || meta.interviewAt === "") {
      interviewAt = null;
    } else {
      interviewAt = parseInterviewAt(meta.interviewAt);
    }
  }

  const notes =
    meta?.notes !== undefined ? meta.notes?.trim() || null : undefined;
  if (notes && notes.length > 1000) {
    throw new ValidationError("Catatan maksimal 1000 karakter.");
  }

  return db.transaction(async (tx) => {
    const [cand] = await tx
      .select()
      .from(jobCandidates)
      .where(
        and(eq(jobCandidates.id, candidateId), eq(jobCandidates.orgId, orgId)),
      )
      .limit(1)
      .for("update");

    if (!cand) {
      throw new NotFoundError("Kandidat tidak ditemukan.");
    }

    if (!canAdvanceCandidate(cand.stage, nextStage)) {
      throw new ValidationError(
        "Perpindahan tahap kandidat tidak sesuai alur rekrutmen.",
      );
    }

    const [updated] = await tx
      .update(jobCandidates)
      .set({
        stage: nextStage,
        ...(interviewAt !== undefined ? { interviewAt } : {}),
        ...(notes !== undefined ? { notes } : {}),
      })
      .where(
        and(eq(jobCandidates.id, candidateId), eq(jobCandidates.orgId, orgId)),
      )
      .returning();

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: "hrm.recruitment.candidate.stage",
        entity: "job_candidate",
        entityId: cand.id,
        metadata: { from: cand.stage, to: nextStage },
      },
      tx,
    );

    return updated;
  });
}

export async function onboardCandidate(
  actorId: string,
  orgId: string,
  candidateId: string,
  input: {
    employeeNo: string;
    baseSalary: number;
    taxStatus?: "TK0" | "TK1" | "TK2" | "TK3" | "KI0" | "KI1" | "KI2" | "KI3";
    branchId?: string | null;
    departmentId?: string | null;
  },
) {
  await requireOrgRole(actorId, orgId, "admin");
  if (!isUuid(candidateId)) {
    throw new ValidationError("ID kandidat tidak valid.");
  }
  const employeeNo = input.employeeNo.trim();
  if (!employeeNo) {
    throw new ValidationError("Nomor karyawan wajib diisi.");
  }
  if (employeeNo.length > 40) {
    throw new ValidationError("Nomor karyawan maksimal 40 karakter.");
  }
  assertSafeAmount(input.baseSalary, "Gaji pokok");
  const taxStatus = input.taxStatus ?? "TK0";
  if (!VALID_TAX_STATUSES.has(taxStatus)) {
    throw new ValidationError("Status pajak TER tidak valid.");
  }

  return db.transaction(async (tx) => {
    const [cand] = await tx
      .select()
      .from(jobCandidates)
      .where(
        and(eq(jobCandidates.id, candidateId), eq(jobCandidates.orgId, orgId)),
      )
      .limit(1)
      .for("update");

    if (!cand) {
      throw new NotFoundError("Kandidat tidak ditemukan.");
    }
    assertOnboardReady(cand.stage);
    if (cand.employeeId) {
      throw new ValidationError(
        "Kandidat ini sudah terhubung ke data karyawan.",
      );
    }

    const [job] = await tx
      .select({
        branchId: jobPostings.branchId,
        departmentId: jobPostings.departmentId,
      })
      .from(jobPostings)
      .where(and(eq(jobPostings.id, cand.jobId), eq(jobPostings.orgId, orgId)))
      .limit(1);

    const branchId = input.branchId?.trim() || job?.branchId || null;
    const departmentId =
      input.departmentId?.trim() || job?.departmentId || null;

    if (branchId) {
      if (!isUuid(branchId)) {
        throw new ValidationError("ID cabang tidak valid.");
      }
      // L20: Verify org-scoped branch exists before insert.
      const [branch] = await tx
        .select({ id: branches.id })
        .from(branches)
        .where(and(eq(branches.id, branchId), eq(branches.orgId, orgId)))
        .limit(1);
      if (!branch) {
        throw new NotFoundError("Cabang tidak ditemukan.");
      }
    }
    if (departmentId) {
      if (!isUuid(departmentId)) {
        throw new ValidationError("ID departemen tidak valid.");
      }
      // L20: Verify org-scoped department exists before insert.
      const [dept] = await tx
        .select({ id: departments.id })
        .from(departments)
        .where(
          and(eq(departments.id, departmentId), eq(departments.orgId, orgId)),
        )
        .limit(1);
      if (!dept) {
        throw new NotFoundError("Departemen tidak ditemukan.");
      }
    }

    let createdEmployee;
    try {
      const [emp] = await tx
        .insert(employees)
        .values({
          orgId,
          branchId,
          departmentId,
          employeeNo,
          name: cand.name,
          status: "active",
          taxStatus,
          baseSalary: input.baseSalary,
          phone: cand.phone,
          hireDate: jakartaDateISO(new Date()),
        })
        .returning();
      createdEmployee = emp;
    } catch (error) {
      const { code, constraint } = pgErrorParts(error);
      if (
        code === "23505" &&
        (constraint === "employees_org_no_unique" ||
          constraint === "employees_org_no_lower_unique")
      ) {
        throw new ValidationError(
          "Nomor karyawan sudah dipakai di organisasi ini.",
        );
      }
      if (code === "23503") {
        throw new ValidationError(
          "Referensi cabang atau departemen tidak valid di organisasi ini.",
        );
      }
      throw error;
    }

    const [updatedCandidate] = await tx
      .update(jobCandidates)
      .set({
        stage: "hired",
        employeeId: createdEmployee.id,
      })
      .where(
        and(eq(jobCandidates.id, candidateId), eq(jobCandidates.orgId, orgId)),
      )
      .returning();

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: "hrm.recruitment.onboard",
        entity: "job_candidate",
        entityId: cand.id,
        metadata: {
          employeeId: createdEmployee.id,
          employeeNo: createdEmployee.employeeNo,
        },
      },
      tx,
    );

    return { candidate: updatedCandidate, employee: createdEmployee };
  });
}
