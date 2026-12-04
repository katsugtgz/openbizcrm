"use server";

import { runAction, type ActionResult } from "@/lib/action-gate";
import { jakartaDateISO } from "@/lib/date";
import {
  createProject,
  deleteProject,
  updateProject,
  type ProjectStatus,
} from "@/lib/repos/project-repo";
import { ValidationError } from "@/lib/safe-redirect-error";
import {
  createTask,
  createTaskTemplate,
  deleteTask,
  deleteTaskTemplate,
  generateDailyTasks,
  reorderTask,
  updateTask,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/tasks/service";
import { startTimer, stopTimer } from "@/lib/timesheet/service";

export type { ActionResult };

// ---------------- Projects ----------------

export async function createProjectAction(
  formData: FormData,
): Promise<ActionResult> {
  const name = String(formData.get("name") ?? "").trim();
  const clientCompanyId = String(formData.get("clientCompanyId") ?? "") || null;
  return runAction(
    { scope: "proyek", revalidate: "/proyek" },
    async ({ userId, orgId }) => {
      if (!name) throw new ValidationError("Nama proyek wajib diisi.");
      await createProject(userId, orgId, { name, clientCompanyId });
    },
  );
}

export async function updateProjectStatusAction(
  projectId: string,
  status: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "proyek", revalidate: ["/proyek", `/proyek/${projectId}`] },
    async ({ userId, orgId }) => {
      await updateProject(userId, orgId, projectId, {
        status: status as ProjectStatus,
      });
    },
  );
}

export async function deleteProjectAction(
  projectId: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "proyek", revalidate: "/proyek" },
    async ({ userId, orgId }) => {
      await deleteProject(userId, orgId, projectId);
      return { redirectTo: "/proyek" };
    },
  );
}

// ---------------- Tasks ----------------

export async function createTaskAction(
  formData: FormData,
): Promise<ActionResult> {
  const projectId = String(formData.get("projectId") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const priority = String(formData.get("priority") ?? "medium");
  const dueDate = String(formData.get("dueDate") ?? "") || null;
  return runAction(
    { scope: "proyek", revalidate: `/proyek/${projectId}` },
    async ({ userId, orgId }) => {
      if (!title) throw new ValidationError("Judul task wajib diisi.");
      await createTask(userId, orgId, projectId, {
        title,
        priority: priority as TaskPriority,
        dueDate,
      });
    },
  );
}

export async function reorderTaskAction(
  projectId: string,
  taskId: string,
  toStatus: string,
  toIndex: number,
): Promise<ActionResult> {
  // Revalidate: tanpa ini kartu kembali ke kolom lama sementara toast bilang
  // sukses (cubic P1 task-board:225).
  return runAction(
    { scope: "proyek", revalidate: `/proyek/${projectId}` },
    async ({ userId, orgId }) => {
      await reorderTask(
        userId,
        orgId,
        taskId,
        toStatus as TaskStatus,
        Math.max(0, Math.trunc(toIndex)),
      );
    },
  );
}

export async function setTaskDueAction(
  taskId: string,
  projectId: string,
  dueDate: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "proyek", revalidate: `/proyek/${projectId}` },
    async ({ userId, orgId }) => {
      await updateTask(userId, orgId, taskId, { dueDate: dueDate || null });
    },
  );
}

export async function deleteTaskAction(
  taskId: string,
  projectId: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "proyek", revalidate: `/proyek/${projectId}` },
    async ({ userId, orgId }) => {
      await deleteTask(userId, orgId, taskId);
    },
  );
}

// ---------------- Timesheet ----------------

export async function startTimerAction(
  taskId: string,
  projectId: string,
): Promise<ActionResult> {
  return runAction(
    {
      scope: "proyek",
      revalidate: [`/proyek/${projectId}`, "/proyek/timesheet"],
    },
    async ({ userId, orgId }) => {
      await startTimer(userId, orgId, taskId);
    },
  );
}

export async function stopTimerAction(): Promise<ActionResult> {
  return runAction(
    { scope: "proyek", revalidate: "/proyek/timesheet" },
    async ({ userId, orgId }) => {
      await stopTimer(userId, orgId);
    },
  );
}

// ---------------- Tugas Harian (templates) ----------------

export async function createTemplateAction(
  formData: FormData,
): Promise<ActionResult> {
  const name = String(formData.get("name") ?? "");
  const priority = String(formData.get("priority") ?? "medium") as TaskPriority;
  return runAction(
    { scope: "proyek", revalidate: "/proyek/harian" },
    async ({ userId, orgId }) => {
      await createTaskTemplate(userId, orgId, { name, priority });
    },
  );
}

export async function deleteTemplateAction(
  templateId: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "proyek", revalidate: "/proyek/harian" },
    async ({ userId, orgId }) => {
      await deleteTaskTemplate(userId, orgId, templateId);
    },
  );
}

/**
 * Generate task hari ini dari semua template ke proyek pilihan.
 * Skip template yang sudah jadi task hari ini (judul sama, proyek sama).
 */
export async function generateTodayAction(
  projectId: string,
): Promise<ActionResult & { created: number }> {
  return runAction(
    {
      scope: "proyek",
      revalidate: `/proyek/${projectId}`,
      errorDefaults: { created: 0 },
    },
    async ({ userId, orgId }) => {
      // WIB kalender, bukan UTC — 00:00–06:59 WIB UTC masih hari sebelumnya
      // (cubic P2 proyek-actions:266).
      const today = jakartaDateISO(new Date());
      const { created } = await generateDailyTasks(
        userId,
        orgId,
        projectId,
        today,
      );
      return { created };
    },
  );
}
