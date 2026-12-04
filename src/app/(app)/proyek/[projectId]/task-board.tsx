"use client";

import { useMemo, useState, useTransition } from "react";
import { Play, X } from "lucide-react";
import { toast } from "sonner";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type { Task } from "@/db/schema";
import {
  reorderTaskAction,
  startTimerAction,
  deleteTaskAction,
} from "@/app/(app)/proyek/actions";
import { cn } from "cn";

const COLUMNS = [
  { value: "todo", label: "To Do" },
  { value: "in_progress", label: "Dikerjakan" },
  { value: "review", label: "Review" },
  { value: "done", label: "Selesai" },
  { value: "blocked", label: "Terblokir" },
] as const;

const PRIORITY_BADGE: Record<string, string> = {
  low: "border border-status-neutral-border/75 bg-status-neutral-bg text-status-neutral-fg",
  medium: "border border-status-info-border/75 bg-status-info-bg text-status-info-fg",
  high: "border border-status-orange-border/75 bg-status-orange-bg text-status-orange-fg",
  urgent: "border border-status-error-border/75 bg-status-error-bg text-status-error-fg",
};

const PRIORITY_LABEL: Record<string, string> = {
  low: "Rendah",
  medium: "Sedang",
  high: "Tinggi",
  urgent: "Mendesak",
};

interface TaskView extends Task {
  assigneeName?: string | null;
}

function TaskCard({
  task,
  columnStatus,
}: {
  task: TaskView;
  columnStatus: string;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: task.id,
  });
  // Kartu juga drop target: drop id "<status>:<taskId>" memberi index
  // presisi (sebelum kartu ini), drop area kolom = akhir kolom (cubic P2
  // task-board:214).
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `${columnStatus}:${task.id}`,
  });
  return (
    <div
      ref={(node) => {
        setNodeRef(node);
        setDropRef(node);
      }}
      {...listeners}
      {...attributes}
      className={cn(
        "cursor-grab touch-none rounded-xl border border-border bg-card p-3 shadow-elevation-low transition-all duration-150 hover:border-border-strong hover:shadow-elevation-med active:cursor-grabbing dark:bg-secondary/80",
        isDragging && "opacity-40",
        isOver && "ring-2 ring-brand/45",
      )}
      aria-roledescription="Kartu dapat diseret"
    >
      <p className="text-[13px] leading-snug font-semibold text-foreground">
        {task.title}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-[11px] font-medium",
            PRIORITY_BADGE[task.priority] ?? "",
          )}
        >
          {PRIORITY_LABEL[task.priority] ?? task.priority}
        </span>
        {task.dueDate && (
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {task.dueDate}
          </span>
        )}
        {task.assigneeName && (
          <span className="text-[11px] text-muted-foreground">
            {task.assigneeName}
          </span>
        )}
      </div>
    </div>
  );
}

function Column({
  status,
  label,
  tasks,
  projectId,
}: {
  status: string;
  label: string;
  tasks: TaskView[];
  projectId: string;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const [pending, startTransition] = useTransition();

  function startTimer(taskId: string) {
    startTransition(async () => {
      const result = await startTimerAction(taskId, projectId);
      if (result.ok) toast.success("Timer dimulai.");
      else toast.error(result.error ?? "Gagal memulai timer.");
    });
  }

  function removeTask(taskId: string) {
    startTransition(async () => {
      const result = await deleteTaskAction(taskId, projectId);
      if (result.ok) toast.success("Task dihapus.");
      else toast.error(result.error ?? "Gagal.");
    });
  }

  return (
    <div
      className="flex min-w-[230px] flex-1 flex-col gap-2 rounded-2xl border border-border bg-muted/45 p-2.5 dark:bg-card/85"
      style={{ contentVisibility: "auto" }}
    >
      <div className="flex items-center justify-between px-1">
        <h3 className="font-heading text-xs font-semibold tracking-wide text-foreground uppercase">
          {label}
        </h3>
        <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-medium tabular-nums text-foreground dark:bg-secondary">
          {tasks.length}
        </span>
      </div>
      <div
        ref={setNodeRef}
        className={cn(
          "flex min-h-[120px] flex-1 flex-col gap-2 rounded-xl p-1 transition-colors",
          isOver && "bg-brand-muted/50 ring-2 ring-brand/45",
        )}
      >
        {tasks.map((task) => (
          <div key={task.id} className="group/card relative">
            <TaskCard task={task} columnStatus={status} />
            {/* Tetap di layout, muncul saat hover ATAU fokus keyboard —
                hidden membuat tombol tak bisa di-tab (cubic P2
                task-board:134). */}
            {/* pointer-events-none default: opacity-0 saja masih menangkap
                klik kartu (cubic P3 task-board:154). */}
            {/* Di layar sentuh tombol selalu tampil: ditaruh di bawah kartu
                (static), bukan menimpa baris judul. */}
            <div className="pointer-events-none absolute top-1.5 right-1.5 flex gap-1 opacity-0 transition-opacity group-hover/card:pointer-events-auto group-hover/card:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:static [@media(hover:none)]:mt-1 [@media(hover:none)]:justify-end [@media(hover:none)]:gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  startTimer(task.id);
                }}
                disabled={pending}
                className="inline-flex min-h-6 items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground shadow-elevation-low hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:min-h-8"
                aria-label={`Mulai timer untuk ${task.title}`}
              >
                <Play className="size-3" aria-hidden="true" />
                Timer
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  removeTask(task.id);
                }}
                disabled={pending}
                className="inline-flex size-6 items-center justify-center rounded-md border border-border bg-card text-destructive shadow-elevation-low hover:bg-status-error-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:size-8"
                aria-label={`Hapus ${task.title}`}
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
        {tasks.length === 0 && (
          <p className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border/80 py-6 text-center text-xs text-muted-foreground">
            Belum ada tugas
          </p>
        )}
      </div>
    </div>
  );
}

export function TaskBoard({
  projectId,
  tasks,
}: {
  projectId: string;
  tasks: TaskView[];
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    // Keyboard: user keyboard bisa memindah task (Space untuk angkat,
    // arrow untuk geser, Space untuk drop) — cubic P2 task-board:182.
    // Ponytail: coordinateGetter default (tanpa snap per kartu).
    useSensor(KeyboardSensor, {}),
  );

  const byStatus = useMemo(() => {
    const map = new Map<string, TaskView[]>();
    for (const c of COLUMNS) map.set(c.value, []);
    for (const t of tasks) {
      if (!map.has(t.status)) map.set(t.status, []);
      map.get(t.status)!.push(t);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.position - b.position);
    }
    return map;
  }, [tasks]);

  const activeTask = activeId ? tasks.find((t) => t.id === activeId) : null;

  function onDragStart(e: DragStartEvent) {
    setActiveId(String(e.active.id));
  }

  // Escape saat drag: overlay harus ikut hilang (cubic P2 task-board:206).
  function onDragCancel() {
    setActiveId(null);
  }

  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    const taskId = String(e.active.id);
    // Over id: "<status>:<taskId>" (kartu) atau "<status>" (area kolom).
    const overId = e.over ? String(e.over.id) : null;
    if (!overId) return;
    const [toStatus, overTaskId] = overId.includes(":")
      ? overId.split(":")
      : [overId, null];
    if (!toStatus) return;
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const column = byStatus.get(toStatus) ?? [];
    // Index target: drop di kartu = sebelum kartu itu (cubic P2
    // task-board:214), drop di area kosong kolom = akhir kolom. Drop pada
    // diri sendiri = tidak berubah.
    const overIndex = overTaskId
      ? column.findIndex((t) => t.id === overTaskId)
      : column.length;
    if (overIndex < 0) return;
    const currentIndex = column.findIndex((t) => t.id === taskId);
    // Dalam satu kolom dan posisi tidak berubah (sebelum kartu lain
    // berarti tetap di tempat ketika kartu di atasnya) — tanpa server.
    if (
      task.status === toStatus &&
      (currentIndex === overIndex || currentIndex + 1 === overIndex)
    ) {
      return;
    }
    startTransition(async () => {
      const result = await reorderTaskAction(
        projectId,
        taskId,
        toStatus,
        currentIndex < overIndex ? overIndex - 1 : overIndex,
      );
      if (result.ok) {
        toast.success("Task dipindahkan.");
      } else {
        toast.error(result.error ?? "Gagal memindahkan task.");
      }
    });
  }

  return (
    <DndContext
      id={`project-task-board-${projectId}`}
      sensors={sensors}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <div
        className="flex gap-3 overflow-x-auto pb-2"
        aria-busy={pending}
        aria-label="Papan task"
      >
        {COLUMNS.map((c) => (
          <Column
            key={c.value}
            status={c.value}
            label={c.label}
            tasks={byStatus.get(c.value) ?? []}
            projectId={projectId}
          />
        ))}
      </div>
      <DragOverlay>
        {activeTask ? (
          <div className="rounded-xl border border-border bg-card p-3 shadow-elevation-high">
            <p className="text-[13px] font-semibold text-foreground">
              {activeTask.title}
            </p>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

export { COLUMNS };
