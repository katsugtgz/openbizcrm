"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, asc, eq, isNull, max } from "drizzle-orm";
import { db } from "@/db";
import {
  projects,
  tasks as tasksTable,
  taskTemplates,
  timesheets,
} from "@/db/schema";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { assertProjectInOrg, TASK_TITLE_MAX } from "@/lib/tasks/service";
import { recordAuditBatch } from "@/lib/repos/audit-repo";
import {
  createProject,
  updateProject,
  deleteProject,
} from "@/lib/repos/project-repo";
import {
  createTask,
  updateTask,
  deleteTask,
  reorderTask,
  type TaskStatus,
} from "@/lib/tasks/service";
import { startTimer, stopTimer } from "@/lib/timesheet/service";
import { assertISODate } from "@/lib/accounting/engine";
import { isUuid } from "@/app/api/_lib/guards";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";

const PROJECT_STATUSES = new Set([
  "planning",
  "active",
  "on_hold",
  "done",
  "cancelled",
] as const);
const TASK_PRIORITIES = new Set(["low", "medium", "high", "urgent"] as const);
const TASK_STATUSES = new Set([
  "todo",
  "in_progress",
  "review",
  "done",
  "blocked",
] as const);

export interface ActionResult {
  ok: boolean;
  error?: string;
  redirectTo?: string;
}

/**
 * Auth boundary: WorkOS session IDs -> internal UUIDs (cubic P0 proyek:39).
 * requireOrgRole/repos accept database UUIDs only; session user.id/orgId
 * are WorkOS "user_…"/"org_…" values and fail the UUID contract.
 */
async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) throw new Error("Tidak ada organisasi aktif.");
  return { user, ...ids };
}

function errMessage(error: unknown): string {
  return safeActionError(error, "Terjadi kesalahan.");
}

// ---------------- Projects ----------------

export async function createProjectAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const name = String(formData.get("name") ?? "").trim();
  const clientCompanyId =
    String(formData.get("clientCompanyId") ?? "").trim() || null;
  try {
    if (!name) throw new ValidationError("Nama proyek wajib diisi.");
    if (clientCompanyId && !isUuid(clientCompanyId)) {
      throw new ValidationError("Perusahaan klien tidak valid.");
    }
    await createProject(userId, orgId, { name, clientCompanyId });
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath("/proyek");
  return { ok: true };
}

export async function updateProjectStatusAction(
  projectId: string,
  status: string,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(projectId)) throw new ValidationError("Proyek tidak valid.");
    if (
      !PROJECT_STATUSES.has(
        status as "planning" | "active" | "on_hold" | "done" | "cancelled",
      )
    ) {
      throw new ValidationError("Status proyek tidak valid.");
    }
    await updateProject(userId, orgId, projectId, {
      status: status as
        "planning" | "active" | "on_hold" | "done" | "cancelled",
    });
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath("/proyek");
  revalidatePath(`/proyek/${projectId}`);
  return { ok: true };
}

export async function deleteProjectAction(
  projectId: string,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(projectId)) throw new ValidationError("Proyek tidak valid.");
    await deleteProject(userId, orgId, projectId);
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath("/proyek");
  return { ok: true, redirectTo: "/proyek" };
}

// ---------------- Tasks ----------------

export async function createTaskAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const projectId = String(formData.get("projectId") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim();
  const priority = String(formData.get("priority") ?? "medium").trim();
  const dueDate = String(formData.get("dueDate") ?? "").trim() || null;
  try {
    if (!isUuid(projectId)) throw new ValidationError("Proyek tidak valid.");
    if (!title) throw new ValidationError("Judul task wajib diisi.");
    if (
      !TASK_PRIORITIES.has(priority as "low" | "medium" | "high" | "urgent")
    ) {
      throw new ValidationError("Prioritas task tidak valid.");
    }
    if (dueDate) assertISODate(dueDate, "Tanggal jatuh tempo");
    await createTask(userId, orgId, projectId, {
      title,
      priority: priority as "low" | "medium" | "high" | "urgent",
      dueDate,
    });
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath(`/proyek/${projectId}`);
  return { ok: true };
}

export async function reorderTaskAction(
  projectId: string,
  taskId: string,
  toStatus: string,
  toIndex: number,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(projectId) || !isUuid(taskId)) {
      throw new ValidationError("Proyek atau task tidak valid.");
    }
    if (!TASK_STATUSES.has(toStatus as TaskStatus)) {
      throw new ValidationError("Status task tidak valid.");
    }
    if (!Number.isFinite(toIndex)) {
      throw new ValidationError("Posisi task tidak valid.");
    }
    await reorderTask(
      userId,
      orgId,
      taskId,
      toStatus as TaskStatus,
      Math.max(0, Math.trunc(toIndex)),
    );
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  // Revalidate: tanpa ini kartu kembali ke kolom lama sementara toast bilang
  // sukses (cubic P1 task-board:225).
  revalidatePath(`/proyek/${projectId}`);
  return { ok: true };
}

export async function setTaskDueAction(
  taskId: string,
  projectId: string,
  dueDate: string,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(projectId) || !isUuid(taskId)) {
      throw new ValidationError("Proyek atau task tidak valid.");
    }
    const cleanDate = dueDate.trim();
    if (cleanDate) assertISODate(cleanDate, "Tanggal jatuh tempo");
    await updateTask(userId, orgId, taskId, { dueDate: cleanDate || null });
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath(`/proyek/${projectId}`);
  return { ok: true };
}

export async function deleteTaskAction(
  taskId: string,
  projectId: string,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(projectId) || !isUuid(taskId)) {
      throw new ValidationError("Proyek atau task tidak valid.");
    }
    await deleteTask(userId, orgId, taskId);
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath(`/proyek/${projectId}`);
  return { ok: true };
}

// ---------------- Timesheet ----------------

export async function startTimerAction(
  taskId: string,
  projectId: string,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(projectId) || !isUuid(taskId)) {
      throw new ValidationError("Proyek atau task tidak valid.");
    }
    await startTimer(userId, orgId, taskId);
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath(`/proyek/${projectId}`);
  revalidatePath("/proyek/timesheet");
  return { ok: true };
}

export async function stopTimerAction(): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    await stopTimer(userId, orgId);
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath("/proyek/timesheet");
  return { ok: true };
}

// ---------------- Tugas Harian (templates) ----------------

const TEMPLATE_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

export async function createTemplateAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const name = String(formData.get("name") ?? "").trim();
  const priorityRaw = String(formData.get("priority") ?? "medium").trim();
  try {
    if (
      !TEMPLATE_PRIORITIES.includes(
        priorityRaw as (typeof TEMPLATE_PRIORITIES)[number],
      )
    ) {
      throw new ValidationError("Prioritas template tidak valid.");
    }
    const priority = priorityRaw as (typeof TEMPLATE_PRIORITIES)[number];
    if (!name) throw new ValidationError("Nama template wajib diisi.");
    // Nama jadi title task daily — ikut batas b-tree index (cubic P2 0012:3),
    // sama dengan TASK_TITLE_MAX di task service.
    if (name.length > TASK_TITLE_MAX)
      throw new ValidationError("Nama template melebihi batas karakter.");
    // createProject membutuhkan role admin; template dibatasi admin juga.
    await requireOrgRole(userId, orgId, "admin");
    await db.insert(taskTemplates).values({ orgId, name, priority });
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath("/proyek/harian");
  return { ok: true };
}

export async function deleteTemplateAction(
  templateId: string,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(templateId)) throw new ValidationError("Template tidak valid.");
    await requireOrgRole(userId, orgId, "admin");
    await db
      .delete(taskTemplates)
      .where(
        and(eq(taskTemplates.id, templateId), eq(taskTemplates.orgId, orgId)),
      );
  } catch (error) {
    return { ok: false, error: errMessage(error) };
  }
  revalidatePath("/proyek/harian");
  return { ok: true };
}

/**
 * Generate task hari ini dari semua template ke proyek pilihan.
 * Skip template yang sudah jadi task hari ini (judul sama, proyek sama).
 */
export async function generateTodayAction(
  projectId: string,
): Promise<ActionResult & { created: number }> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(projectId)) throw new ValidationError("Proyek tidak valid.");
    const templates = await db
      .select()
      .from(taskTemplates)
      .where(eq(taskTemplates.orgId, orgId))
      .orderBy(asc(taskTemplates.name));
    if (templates.length === 0) {
      throw new ValidationError("Belum ada template tugas.");
    }

    // WIB kalender, bukan UTC — 00:00–06:59 WIB UTC masih hari sebelumnya
    // (cubic P2 proyek-actions:266).
    const today = jakartaDateISO(new Date());
    await requireOrgRole(userId, orgId, "member");
    await assertProjectInOrg(orgId, projectId);
    // Atomic check-and-create: partial unique index (org, project,
    // dailyForDate, title) WHERE source='daily' + onConflictDoNothing menutup
    // duplikat template & request konkuren. Pre-read hanya optimasi counter.
    const existing = await db
      .select({ title: tasksTable.title })
      .from(tasksTable)
      .where(
        and(
          eq(tasksTable.orgId, orgId),
          eq(tasksTable.projectId, projectId),
          eq(tasksTable.source, "daily"),
          eq(tasksTable.dailyForDate, today),
        ),
      );
    const existingTitles = new Set(existing.map((r) => r.title));

    // Posisi kolom "todo" dialokasikan berurutan, bukan 0 semua —
    // posisi 0 berganda bikin urutan kanban tidak stabil
    // (cubic P2 proyek-actions:298). Max-read TANPA filter dueDate: posisi
    // kanban dialokasikan lintas seluruh kolom status, bukan hanya task hari
    // ini (cubic P2 proyek-actions:299). Race-safety (cubic P2
    // proyek-actions:318): FOR UPDATE baris project + max-read + insert
    // dalam satu transaksi, seperti createTask.
    let nextPos = -1;
    let created = 0;
    const createdRows: { id: string; title: string }[] = [];
    await db.transaction(async (tx) => {
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)))
        .for("update");
      const [{ maxPos }] = await tx
        .select({ maxPos: max(tasksTable.position) })
        .from(tasksTable)
        .where(
          and(
            eq(tasksTable.orgId, orgId),
            eq(tasksTable.projectId, projectId),
            eq(tasksTable.status, "todo"),
          ),
        );
      nextPos = (maxPos ?? -1) + 1;
      for (const t of templates) {
        if (existingTitles.has(t.name)) continue;
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi; nextPos bergantung pada hasil sisipan sebelumnya (onConflictDoNothing)
        const [row] = await tx
          .insert(tasksTable)
          .values({
            orgId,
            projectId,
            title: t.name,
            description: t.description,
            priority: t.priority,
            dueDate: today,
            source: "daily",
            dailyForDate: today,
            position: nextPos,
          })
          // onConflictDoNothing({ target }) tak bisa menyebut partial index —
          // tanpa target = DO NOTHING untuk semua constraint/index.
          .onConflictDoNothing()
          .returning();
        if (row) {
          created++;
          nextPos++;
          createdRows.push({ id: row.id, title: row.title });
        }
      }
      // One audit row per new task, written INSIDE the transaction: if the
      // audit fails, the newly created daily tasks roll back too, so no
      // task is stored without an audit.
      await recordAuditBatch(
        createdRows.map((row) => ({
          orgId,
          userId,
          action: "task.create",
          entity: "task",
          entityId: row.id,
          metadata: { projectId, title: row.title, daily: true },
        })),
        tx,
      );
    });
    revalidatePath(`/proyek/${projectId}`);
    return { ok: true, created };
  } catch (error) {
    return { ok: false, created: 0, error: errMessage(error) };
  }
}

/** Timer terbuka milik user (untuk banner). */
export async function getOpenTimerAction(): Promise<{
  ok: boolean;
  timer: { id: string; taskId: string } | null;
}> {
  const { userId, orgId } = await requireSession();
  const [open] = await db
    .select({ id: timesheets.id, taskId: timesheets.taskId })
    .from(timesheets)
    .where(
      and(
        eq(timesheets.userId, userId),
        eq(timesheets.orgId, orgId),
        isNull(timesheets.endedAt),
      ),
    )
    .limit(1);
  return { ok: true, timer: open ?? null };
}
