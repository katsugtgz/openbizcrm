"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { jakartaDateISO } from "@/lib/attendance/rules";
import {
  createProject,
  updateProject,
  deleteProject,
  type ProjectStatus,
} from "@/lib/repos/project-repo";
import {
  createTask,
  updateTask,
  deleteTask,
  reorderTask,
  createTaskTemplate,
  deleteTaskTemplate,
  generateDailyTasks,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/tasks/service";
import { startTimer, stopTimer } from "@/lib/timesheet/service";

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
  return error instanceof Error ? error.message : "Terjadi kesalahan.";
}

// ---------------- Projects ----------------

export async function createProjectAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const name = String(formData.get("name") ?? "").trim();
  const clientCompanyId = String(formData.get("clientCompanyId") ?? "") || null;
  try {
    if (!name) throw new Error("Nama proyek wajib diisi.");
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
    await updateProject(userId, orgId, projectId, {
      status: status as ProjectStatus,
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
  const projectId = String(formData.get("projectId") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const priority = String(formData.get("priority") ?? "medium");
  const dueDate = String(formData.get("dueDate") ?? "") || null;
  try {
    if (!title) throw new Error("Judul task wajib diisi.");
    await createTask(userId, orgId, projectId, {
      title,
      priority: priority as TaskPriority,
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
    await updateTask(userId, orgId, taskId, { dueDate: dueDate || null });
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

export async function createTemplateAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const name = String(formData.get("name") ?? "");
  const priority = String(formData.get("priority") ?? "medium") as TaskPriority;
  try {
    await createTaskTemplate(userId, orgId, { name, priority });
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
    await deleteTaskTemplate(userId, orgId, templateId);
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
    // WIB kalender, bukan UTC — 00:00–06:59 WIB UTC masih hari sebelumnya
    // (cubic P2 proyek-actions:266).
    const today = jakartaDateISO(new Date());
    const { created } = await generateDailyTasks(
      userId,
      orgId,
      projectId,
      today,
    );
    revalidatePath(`/proyek/${projectId}`);
    return { ok: true, created };
  } catch (error) {
    return { ok: false, created: 0, error: errMessage(error) };
  }
}
