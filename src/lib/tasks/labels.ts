import type { ProjectStatus } from "@/lib/repos/project-repo";
import type { TaskPriority } from "@/lib/tasks/service";

/**
 * Shared project status and task priority metadata for server & client UI
 * (no "use client", no @/db).
 */

export interface ProjectStatusMeta {
  label: string;
  variant: "warning" | "success" | "orange" | "info" | "destructive";
}

export const PROJECT_STATUS_META: Record<ProjectStatus, ProjectStatusMeta> = {
  planning: { label: "Perencanaan", variant: "warning" },
  active: { label: "Aktif", variant: "success" },
  on_hold: { label: "Ditahan", variant: "orange" },
  done: { label: "Selesai", variant: "info" },
  cancelled: { label: "Dibatalkan", variant: "destructive" },
};

export const PROJECT_STATUS_OPTIONS: readonly {
  value: ProjectStatus;
  label: string;
}[] = (Object.keys(PROJECT_STATUS_META) as ProjectStatus[]).map((value) => ({
  value,
  label: PROJECT_STATUS_META[value].label,
}));

export function projectStatusMeta(status: string): ProjectStatusMeta {
  return (
    PROJECT_STATUS_META[status as ProjectStatus] ?? {
      label: status,
      variant: "info",
    }
  );
}

export interface TaskPriorityMeta {
  label: string;
  variant: "neutral" | "info" | "orange" | "destructive";
  badgeClass: string;
}

export const TASK_PRIORITY_META: Record<TaskPriority, TaskPriorityMeta> = {
  low: {
    label: "Rendah",
    variant: "neutral",
    badgeClass:
      "border border-status-neutral-border/75 bg-status-neutral-bg text-status-neutral-fg",
  },
  medium: {
    label: "Sedang",
    variant: "info",
    badgeClass:
      "border border-status-info-border/75 bg-status-info-bg text-status-info-fg",
  },
  high: {
    label: "Tinggi",
    variant: "orange",
    badgeClass:
      "border border-status-orange-border/75 bg-status-orange-bg text-status-orange-fg",
  },
  urgent: {
    label: "Mendesak",
    variant: "destructive",
    badgeClass:
      "border border-status-error-border/75 bg-status-error-bg text-status-error-fg",
  },
};

export const TASK_PRIORITY_OPTIONS: readonly {
  value: TaskPriority;
  label: string;
}[] = (Object.keys(TASK_PRIORITY_META) as TaskPriority[]).map((value) => ({
  value,
  label: TASK_PRIORITY_META[value].label,
}));

export function taskPriorityMeta(priority: string): TaskPriorityMeta {
  return (
    TASK_PRIORITY_META[priority as TaskPriority] ?? {
      label: priority,
      variant: "neutral",
      badgeClass: "",
    }
  );
}
