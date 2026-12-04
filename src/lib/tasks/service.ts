import { and, asc, eq, getTableColumns, inArray, max, sql } from "drizzle-orm";
import { db } from "@/db";
import { projects, tasks, taskTemplates, timesheets, users } from "@/db/schema";
import { assertISODate } from "@/lib/accounting/engine";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit, recordAuditBatch } from "@/lib/repos/audit-repo";
import { requireProject } from "@/lib/repos/project-repo";
import { ValidationError } from "@/lib/safe-redirect-error";
import { planBoardReorder } from "./reorder";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type Task = typeof tasks.$inferSelect;
export type ProjectTask = Task & { assigneeName: string | null };
export type TaskTemplate = typeof taskTemplates.$inferSelect;

export type TaskStatus = "todo" | "in_progress" | "review" | "done" | "blocked";
export type TaskPriority = "low" | "medium" | "high" | "urgent";

const VALID_PRIORITIES: readonly TaskPriority[] = [
  "low",
  "medium",
  "high",
  "urgent",
];

/** Tenant guard: task milik org lain => NotFoundError. */
export async function requireTask(
  orgId: string,
  taskId: string,
): Promise<Task> {
  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId)))
    .limit(1);
  if (!task) {
    throw new NotFoundError("Task tidak ditemukan.");
  }
  return task;
}

/** Self-ref guard: parentId harus task di org & proyek yang sama. */
async function assertParent(
  orgId: string,
  projectId: string,
  parentId: string,
  exec: Tx | typeof db = db,
): Promise<void> {
  const [parent] = await exec
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, parentId), eq(tasks.orgId, orgId)))
    .limit(1);
  if (!parent || parent.projectId !== projectId) {
    throw new ValidationError("Parent task tidak ditemukan di proyek ini.");
  }
}

/**
 * Cycle guard (cubic P2 tasks:129): parentId tidak boleh turunan dari task.
 * Jalan naik rantai parent dari kandidat sampai habis (tanpa batas depth);
 * kalau ketemu task => cycle. UNION dedupes visited nodes if legacy data
 * already has a cycle.
 */
async function assertNotDescendant(
  orgId: string,
  taskId: string,
  parentId: string,
  exec: Tx | typeof db = db,
): Promise<void> {
  const ancestors = await exec.execute(sql`
    WITH RECURSIVE chain AS (
      SELECT t.id, t.parent_id
      FROM tasks t
      WHERE t.id = ${parentId} AND t.org_id = ${orgId}
      UNION
      SELECT t.id, t.parent_id
      FROM tasks t
      JOIN chain c ON t.id = c.parent_id
      WHERE t.org_id = ${orgId}
    )
    SELECT 1 AS hit FROM chain WHERE id = ${taskId} LIMIT 1
  `);
  const hits =
    Array.isArray(ancestors) === false && "rows" in ancestors
      ? ancestors.rows
      : (ancestors as unknown as Record<string, unknown>[]);
  if (hits.length > 0) {
    throw new ValidationError(
      "Parent task tidak boleh merupakan turunan dari task ini.",
    );
  }
}

/**
 * Batas judul (cubic P2 0010:3, tasks:87): title masuk unique index b-tree
 * (org, project, daily_for_date, title) — limit entri b-tree PostgreSQL
 * ~2704 byte. 500 UTF-16 unit × 4 byte UTF-8 maksimal = 2.000 byte < 2.704.
 */
export const TASK_TITLE_MAX = 500;

const TITLE_VALIDATION_MESSAGES = {
  task: {
    empty: "Judul task wajib diisi.",
    tooLong: "Judul task maksimal 500 karakter.",
  },
  template: {
    empty: "Nama template wajib diisi.",
    tooLong: "Nama template maksimal 500 karakter.",
  },
} as const;

function assertTitleLength(value: string, kind: "task" | "template"): void {
  const msg = TITLE_VALIDATION_MESSAGES[kind];
  if (!value.trim()) {
    throw new ValidationError(msg.empty);
  }
  if (value.length > TASK_TITLE_MAX) {
    throw new ValidationError(msg.tooLong);
  }
}

export interface TaskInput {
  title: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  assigneeId?: string | null;
  parentId?: string | null;
  dueDate?: string | null; // "YYYY-MM-DD"
}

export async function createTask(
  userId: string,
  orgId: string,
  projectId: string,
  input: TaskInput,
): Promise<Task> {
  await requireOrgRole(userId, orgId, "member");
  await requireProject(orgId, projectId);
  // Assignee wajib member org ini: tanpa guard, task bisa dipasang ke user
  // org lain (cross-tenant assignment leak via daftar/kanban assignee).
  if (input.assigneeId) {
    await requireOrgRole(input.assigneeId, orgId, "member");
  }
  assertTitleLength(input.title, "task");
  if (input.dueDate !== undefined && input.dueDate !== null) {
    assertISODate(input.dueDate, "Tenggat");
  }
  if (input.parentId) {
    await assertParent(orgId, projectId, input.parentId);
  }
  const status = input.status ?? "todo";
  // Alokasi position di-serialize per proyek: lock baris project FOR UPDATE
  // di dalam transaksi, jadi max+1 dua request konkuren tidak bentrok
  // (cubic P2 tasks:106).
  const row = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select id from projects where id = ${projectId} for update`,
    );
    const [agg] = await tx
      .select({ maxPos: max(tasks.position) })
      .from(tasks)
      .where(
        and(
          eq(tasks.orgId, orgId),
          eq(tasks.projectId, projectId),
          eq(tasks.status, status),
        ),
      );
    const [r] = await tx
      .insert(tasks)
      .values({
        orgId,
        projectId,
        title: input.title,
        description: input.description ?? null,
        status,
        priority: input.priority ?? "medium",
        assigneeId: input.assigneeId ?? null,
        parentId: input.parentId ?? null,
        dueDate: input.dueDate ?? null,
        position: (agg?.maxPos ?? -1) + 1,
      })
      .returning();
    return r;
  });
  await recordAudit({
    orgId,
    userId,
    action: "task.create",
    entity: "task",
    entityId: row.id,
    metadata: { projectId, title: row.title, status, priority: row.priority },
  });
  return row;
}

export async function updateTask(
  userId: string,
  orgId: string,
  taskId: string,
  input: Partial<TaskInput>,
): Promise<Task> {
  await requireOrgRole(userId, orgId, "member");
  const task = await requireTask(orgId, taskId);
  // Guard yang sama dengan createTask: input diteruskan mentah ke .set().
  if (input.assigneeId) {
    await requireOrgRole(input.assigneeId, orgId, "member");
  }
  if (input.title !== undefined) {
    assertTitleLength(input.title, "task");
  }
  if (input.dueDate !== undefined && input.dueDate !== null) {
    assertISODate(input.dueDate, "Tenggat");
  }
  if (input.parentId) {
    if (input.parentId === taskId) {
      throw new ValidationError(
        "Task tidak bisa menjadi parent dirinya sendiri.",
      );
    }
    await assertParent(orgId, task.projectId, input.parentId);
    await assertNotDescendant(orgId, taskId, input.parentId);
  }
  // Serialize parent mutations per task pair (cubic r4 P2): two concurrent
  // updates could both pass assertNotDescendant and commit a 2-cycle
  // (A.parent = B while B.parent = A). Xact advisory lock on the ordered
  // pair inside the same transaction as the write.
  let row: Task;
  if (input.parentId !== undefined && input.parentId !== null) {
    const parentId: string = input.parentId;
    const [a, b] = [taskId, parentId].sort();
    const lockKey = `${a}|${b}`;
    row = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
      await assertParent(orgId, task.projectId, parentId, tx);
      await assertNotDescendant(orgId, taskId, parentId, tx);
      const [updated] = await tx
        .update(tasks)
        .set(input)
        .where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId)))
        .returning();
      return updated;
    });
  } else {
    const [updated] = await db
      .update(tasks)
      .set(input)
      .where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId)))
      .returning();
    row = updated;
  }
  await recordAudit({
    orgId,
    userId,
    action: "task.update",
    entity: "task",
    entityId: taskId,
    metadata: input as Record<string, unknown>,
  });
  return row;
}

/** Batas snapshot time log di audit task.delete (sisanya cukup terhitung). */
const DELETE_TIMESHEET_SNAPSHOT_MAX = 500;

export async function deleteTask(
  userId: string,
  orgId: string,
  taskId: string,
): Promise<void> {
  await requireOrgRole(userId, orgId, "member");
  const task = await requireTask(orgId, taskId);
  // Lock project yang sama dengan reorder: delete di-serialize terhadap
  // reorder, jadi snapshot kolom reorder tidak bisa basi (cubic P2 tasks:277).
  await db.transaction(async (tx) => {
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, task.projectId), eq(projects.orgId, orgId)))
      .for("update");
    const [locked] = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId)))
      .for("update");
    if (!locked) throw new NotFoundError("Task tidak ditemukan.");
    const linked = await tx
      .select({
        id: timesheets.id,
        userId: timesheets.userId,
        startedAt: timesheets.startedAt,
        endedAt: timesheets.endedAt,
        minutes: timesheets.minutes,
        notes: timesheets.notes,
      })
      .from(timesheets)
      .where(and(eq(timesheets.taskId, taskId), eq(timesheets.orgId, orgId)))
      .orderBy(asc(timesheets.startedAt))
      .limit(DELETE_TIMESHEET_SNAPSHOT_MAX + 1)
      .for("update");
    // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- both reads run on the same transaction connection, and the FOR UPDATE snapshot above must come first
    const [{ total }] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(timesheets)
      .where(and(eq(timesheets.taskId, taskId), eq(timesheets.orgId, orgId)));
    const orphaned = await tx
      .update(tasks)
      .set({ parentId: null })
      .where(and(eq(tasks.parentId, taskId), eq(tasks.orgId, orgId)))
      .returning();
    await tx
      .delete(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId)));
    await recordAudit(
      {
        orgId,
        userId,
        action: "task.delete",
        entity: "task",
        entityId: taskId,
        metadata: {
          title: task.title,
          orphanedSubtaskIds: orphaned.map((t) => t.id),
          timesheetCount: total,
          timesheets: linked
            .slice(0, DELETE_TIMESHEET_SNAPSHOT_MAX)
            .map((t) => ({
              ...t,
              startedAt: t.startedAt.toISOString(),
              endedAt: t.endedAt?.toISOString() ?? null,
            })),
          timesheetsTruncated: total > DELETE_TIMESHEET_SNAPSHOT_MAX,
        },
      },
      tx,
    );
  });
}

/** Daftar task proyek beserta nama assignee, terurut posisi kanban. */
export async function listProjectTasks(
  orgId: string,
  projectId: string,
): Promise<ProjectTask[]> {
  return db
    .select({
      ...getTableColumns(tasks),
      assigneeName: users.name,
    })
    .from(tasks)
    .leftJoin(users, eq(tasks.assigneeId, users.id))
    .where(and(eq(tasks.projectId, projectId), eq(tasks.orgId, orgId)))
    .orderBy(asc(tasks.position));
}

/**
 * Kanban reorder: pindahkan task ke status & index tujuan, renumber kolom
 * asal + tujuan. Urutan relatif item lain dijaga (planBoardReorder, TDD).
 * Lock row project FOR UPDATE sebelum baca kolom mana pun — snapshot kolom
 * konkuren jadi serial, tidak ada duplicate position (cubic P2 tasks:257).
 */
export async function reorderTask(
  userId: string,
  orgId: string,
  taskId: string,
  toStatus: TaskStatus,
  toIndex: number,
): Promise<void> {
  await requireOrgRole(userId, orgId, "member");
  const task = await requireTask(orgId, taskId);

  const fromStatus = await db.transaction(async (tx): Promise<TaskStatus> => {
    // Serialisasi reorder dalam satu project.
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, task.projectId), eq(projects.orgId, orgId)))
      .for("update");

    const [current] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId)))
      .limit(1)
      .for("update");
    if (!current) {
      throw new Error("Permintaan reorder basi; task sudah tidak ada.");
    }
    const fromStatus: TaskStatus = current.status;

    const readColumn = (status: TaskStatus) =>
      tx
        .select({ id: tasks.id, position: tasks.position })
        .from(tasks)
        .where(
          and(
            eq(tasks.orgId, orgId),
            eq(tasks.projectId, current.projectId),
            eq(tasks.status, status),
          ),
        )
        .orderBy(asc(tasks.position))
        .for("update");

    const sourceColumn = await readColumn(fromStatus);
    const targetColumn =
      fromStatus === toStatus ? undefined : await readColumn(toStatus);
    const plan = planBoardReorder({
      taskId,
      fromStatus,
      toStatus,
      toIndex,
      sourceColumn,
      targetColumn,
    });
    if (plan.statusUpdate) {
      await tx
        .update(tasks)
        .set({
          status: plan.statusUpdate.status,
          position: plan.statusUpdate.position,
        })
        .where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId)));
    }
    await persistPositions(tx, orgId, plan.positionUpdates);
    return fromStatus;
  });

  // Audit untuk kedua jalur (cubic P2 tasks:210).
  await recordAudit({
    orgId,
    userId,
    action: "task.reorder",
    entity: "task",
    entityId: taskId,
    metadata: { from: fromStatus, to: toStatus, toIndex },
  });
}

async function persistPositions(
  tx: Tx,
  orgId: string,
  updates: { id: string; position: number }[],
): Promise<void> {
  if (updates.length === 0) return;
  const whens = updates.map(
    (u) => sql`when ${tasks.id} = ${u.id} then ${u.position}`,
  );
  await tx.execute(sql`
    update ${tasks}
    set "position" = (case ${sql.join(whens, sql` `)} end)::integer
    where ${and(
      eq(tasks.orgId, orgId),
      inArray(
        tasks.id,
        updates.map((u) => u.id),
      ),
    )}
  `);
}

// ---------------- Daily Task Templates & Generation ----------------

export async function listTaskTemplates(
  orgId: string,
): Promise<TaskTemplate[]> {
  return db
    .select()
    .from(taskTemplates)
    .where(eq(taskTemplates.orgId, orgId))
    .orderBy(asc(taskTemplates.name));
}

export async function createTaskTemplate(
  userId: string,
  orgId: string,
  input: {
    name: string;
    description?: string | null;
    priority?: TaskPriority;
  },
): Promise<TaskTemplate> {
  await requireOrgRole(userId, orgId, "admin");
  const name = input.name.trim();
  assertTitleLength(name, "template");
  const priority = input.priority ?? "medium";
  if (!VALID_PRIORITIES.includes(priority)) {
    throw new ValidationError("Prioritas template tidak valid.");
  }
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(taskTemplates)
      .values({
        orgId,
        name,
        description: input.description ?? null,
        priority,
      })
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "task_template.create",
        entity: "task_template",
        entityId: row.id,
        metadata: { name: row.name, priority: row.priority },
      },
      tx,
    );
    return row;
  });
}

export async function deleteTaskTemplate(
  userId: string,
  orgId: string,
  templateId: string,
): Promise<void> {
  await requireOrgRole(userId, orgId, "admin");
  await db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(taskTemplates)
      .where(
        and(eq(taskTemplates.id, templateId), eq(taskTemplates.orgId, orgId)),
      )
      .returning();
    if (!deleted) {
      throw new NotFoundError("Template tugas tidak ditemukan.");
    }
    await recordAudit(
      {
        orgId,
        userId,
        action: "task_template.delete",
        entity: "task_template",
        entityId: templateId,
        metadata: { name: deleted.name },
      },
      tx,
    );
  });
}

/**
 * Generate task harian dari seluruh template ke proyek pilihan secara atomik.
 * Template yang sudah dibuat untuk `todayISO` pada proyek tersebut dilewati.
 */
export async function generateDailyTasks(
  userId: string,
  orgId: string,
  projectId: string,
  todayISO: string = jakartaDateISO(new Date()),
): Promise<{ created: number }> {
  assertISODate(todayISO, "Tanggal tugas harian");
  await requireOrgRole(userId, orgId, "member");
  await requireProject(orgId, projectId);

  const templates = await listTaskTemplates(orgId);
  if (templates.length === 0) {
    throw new ValidationError("Belum ada template tugas.");
  }

  let created = 0;
  await db.transaction(async (tx) => {
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)))
      .for("update");
    const existing = await tx
      .select({ title: tasks.title })
      .from(tasks)
      .where(
        and(
          eq(tasks.orgId, orgId),
          eq(tasks.projectId, projectId),
          eq(tasks.source, "daily"),
          eq(tasks.dailyForDate, todayISO),
        ),
      );
    const existingTitles = new Set(existing.map((r) => r.title));
    const [{ maxPos }] = await tx
      .select({ maxPos: max(tasks.position) })
      .from(tasks)
      .where(
        and(
          eq(tasks.orgId, orgId),
          eq(tasks.projectId, projectId),
          eq(tasks.status, "todo"),
        ),
      );
    let nextPos = (maxPos ?? -1) + 1;
    const createdRows: { id: string; title: string }[] = [];
    for (const t of templates) {
      if (existingTitles.has(t.name)) continue;
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi; nextPos bergantung pada hasil sisipan sebelumnya (onConflictDoNothing)
      const [row] = await tx
        .insert(tasks)
        .values({
          orgId,
          projectId,
          title: t.name,
          description: t.description,
          priority: t.priority,
          dueDate: todayISO,
          source: "daily",
          dailyForDate: todayISO,
          position: nextPos,
        })
        .onConflictDoNothing()
        .returning();
      if (row) {
        created++;
        nextPos++;
        createdRows.push({ id: row.id, title: row.title });
      }
    }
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

  return { created };
}
