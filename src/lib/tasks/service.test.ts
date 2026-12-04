import { beforeEach, describe, expect, it, vi } from "vitest";

type Query = { sql: string; params: unknown[] };

const fake = vi.hoisted(() => ({
  queries: [] as Query[],
  rows: [] as unknown[][],
  requireOrgRole: vi.fn(),
  recordAudit: vi.fn(),
  recordAuditBatch: vi.fn(),
}));

vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const schema = await import("@/db/schema");
  const db = drizzle.mock({ schema });
  type Prepared = ReturnType<typeof db._.session.prepareQuery>;
  db._.session.prepareQuery = ((query: Query) => {
    fake.queries.push({ sql: query.sql, params: query.params });
    const prepared = {
      execute: async () => fake.rows.shift() ?? [],
      setToken: () => prepared,
    };
    return prepared as unknown as Prepared;
  }) as typeof db._.session.prepareQuery;
  db._.session.transaction = ((run: (tx: typeof db) => Promise<unknown>) =>
    run(db)) as unknown as typeof db._.session.transaction;
  return { db };
});

vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: fake.requireOrgRole,
}));

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: fake.recordAudit,
  recordAuditBatch: fake.recordAuditBatch,
}));

import { NotFoundError, OrgScopeError } from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";
import { createProject } from "@/lib/repos/project-repo";
import {
  TASK_TITLE_MAX,
  createTask,
  createTaskTemplate,
  deleteTaskTemplate,
  generateDailyTasks,
  listProjectTasks,
  updateTask,
} from "@/lib/tasks/service";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const TASK = "44444444-4444-4444-8444-444444444444";
const TEMPLATE = "55555555-5555-4555-8555-555555555555";

beforeEach(() => {
  fake.queries.length = 0;
  fake.rows.length = 0;
  fake.requireOrgRole.mockReset();
  fake.requireOrgRole.mockResolvedValue({ role: "admin" });
  fake.recordAudit.mockReset();
  fake.recordAudit.mockResolvedValue({});
  fake.recordAuditBatch.mockReset();
  fake.recordAuditBatch.mockResolvedValue([]);
});

describe("project validation", () => {
  it("createProject throws ValidationError (not OrgScopeError) when name is blank", async () => {
    const err = await createProject(USER, ORG, { name: "   " }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect(err).not.toBeInstanceOf(OrgScopeError);
  });
});

describe("task validation", () => {
  it("createTask rejects blank title, oversized title, and invalid dueDate", async () => {
    fake.rows.push([{ id: PROJECT, orgId: ORG }]);
    await expect(
      createTask(USER, ORG, PROJECT, { title: "   " }),
    ).rejects.toThrow(ValidationError);

    fake.rows.push([{ id: PROJECT, orgId: ORG }]);
    await expect(
      createTask(USER, ORG, PROJECT, { title: "x".repeat(TASK_TITLE_MAX + 1) }),
    ).rejects.toThrow(ValidationError);

    fake.rows.push([{ id: PROJECT, orgId: ORG }]);
    await expect(
      createTask(USER, ORG, PROJECT, { title: "Valid", dueDate: "2026-02-30" }),
    ).rejects.toThrow(/kalender/);

    fake.rows.push([{ id: PROJECT, orgId: ORG }]);
    await expect(
      createTask(USER, ORG, PROJECT, { title: "Valid", dueDate: "" }),
    ).rejects.toThrow(/YYYY-MM-DD/);
  });

  it("updateTask rejects blank title, self-parent, and invalid dueDate with ValidationError", async () => {
    fake.rows.push([{ id: TASK, orgId: ORG, projectId: PROJECT }]);
    await expect(
      updateTask(USER, ORG, TASK, { title: "" }),
    ).rejects.toThrow(ValidationError);

    fake.rows.push([{ id: TASK, orgId: ORG, projectId: PROJECT }]);
    await expect(
      updateTask(USER, ORG, TASK, { parentId: TASK }),
    ).rejects.toThrow(ValidationError);

    fake.rows.push([{ id: TASK, orgId: ORG, projectId: PROJECT }]);
    await expect(
      updateTask(USER, ORG, TASK, { dueDate: "2026-13-01" }),
    ).rejects.toThrow(/kalender/);
  });

  it("listProjectTasks left-joins users scoped to project and org", async () => {
    fake.rows.push([
      {
        id: TASK,
        orgId: ORG,
        projectId: PROJECT,
        parentId: null,
        title: "Task 1",
        description: null,
        status: "todo",
        priority: "medium",
        assigneeId: USER,
        position: 0,
        dueDate: null,
        source: "manual",
        dailyForDate: null,
        createdAt: new Date("2026-12-01T00:00:00Z"),
        assigneeName: "Budi",
      },
    ]);

    const rows = await listProjectTasks(ORG, PROJECT);
    expect(rows).toHaveLength(1);
    expect(rows[0].assigneeName).toBe("Budi");
    expect(fake.queries[0].sql).toMatch(/left join "users"/i);
    expect(fake.queries[0].params).toEqual([PROJECT, ORG]);
  });
});

describe("task templates & generateDailyTasks", () => {
  it("createTaskTemplate enforces admin role, validates name, and audits inside tx", async () => {
    await expect(
      createTaskTemplate(USER, ORG, { name: "   " }),
    ).rejects.toThrow(ValidationError);
    expect(fake.requireOrgRole).toHaveBeenCalledWith(USER, ORG, "admin");

    await expect(
      createTaskTemplate(USER, ORG, { name: "a".repeat(TASK_TITLE_MAX + 1) }),
    ).rejects.toThrow(ValidationError);

    const inserted = {
      id: TEMPLATE,
      orgId: ORG,
      name: "Daily standup",
      description: null,
      priority: "high" as const,
    };
    fake.rows.push([inserted]);
    const res = await createTaskTemplate(USER, ORG, {
      name: "  Daily standup  ",
      priority: "high",
    });
    expect(res).toEqual(inserted);
    expect(fake.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        userId: USER,
        action: "task_template.create",
        entity: "task_template",
        entityId: TEMPLATE,
      }),
      expect.anything(),
    );
  });

  it("deleteTaskTemplate throws NotFoundError when missing and audits when deleted", async () => {
    fake.rows.push([]);
    await expect(deleteTaskTemplate(USER, ORG, TEMPLATE)).rejects.toThrow(
      NotFoundError,
    );
    expect(fake.recordAudit).not.toHaveBeenCalled();

    fake.rows.push([
      {
        id: TEMPLATE,
        orgId: ORG,
        name: "Daily standup",
        description: null,
        priority: "medium",
      },
    ]);
    await deleteTaskTemplate(USER, ORG, TEMPLATE);
    expect(fake.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        userId: USER,
        action: "task_template.delete",
        entity: "task_template",
        entityId: TEMPLATE,
      }),
      expect.anything(),
    );
  });

  it("generateDailyTasks validates date, skips existing & conflicting rows, and batch-audits in tx", async () => {
    await expect(
      generateDailyTasks(USER, ORG, PROJECT, "2026-02-30"),
    ).rejects.toThrow(/kalender/);

    // No templates => ValidationError
    fake.rows.push([{ id: PROJECT, orgId: ORG }], []);
    await expect(
      generateDailyTasks(USER, ORG, PROJECT, "2026-12-04"),
    ).rejects.toThrow(ValidationError);

    // 3 templates: "Existing" skipped by pre-read, "Conflict" skipped by ON CONFLICT, "Fresh" created at pos 5
    fake.rows.push(
      [{ id: PROJECT, orgId: ORG }],
      [
        {
          id: "t1",
          orgId: ORG,
          name: "Conflict",
          description: null,
          priority: "low",
        },
        {
          id: "t2",
          orgId: ORG,
          name: "Existing",
          description: null,
          priority: "medium",
        },
        {
          id: "t3",
          orgId: ORG,
          name: "Fresh",
          description: "desc",
          priority: "high",
        },
      ],
      [{ id: PROJECT }], // FOR UPDATE project lock
      [{ title: "Existing" }], // existing daily titles
      [{ maxPos: 4 }], // max todo position
      [], // Conflict insert returns empty
      [{ id: "task-fresh", title: "Fresh", position: 5 }], // Fresh insert returns row
    );

    const out = await generateDailyTasks(USER, ORG, PROJECT, "2026-12-04");
    expect(out).toEqual({ created: 1 });
    expect(fake.recordAuditBatch).toHaveBeenCalledWith(
      [
        {
          orgId: ORG,
          userId: USER,
          action: "task.create",
          entity: "task",
          entityId: "task-fresh",
          metadata: { projectId: PROJECT, title: "Fresh", daily: true },
        },
      ],
      expect.anything(),
    );
  });

  it("generateDailyTasks propagates audit failure inside transaction", async () => {
    fake.recordAuditBatch.mockRejectedValueOnce(new Error("audit_logs down"));
    fake.rows.push(
      [{ id: PROJECT, orgId: ORG }],
      [
        {
          id: "t1",
          orgId: ORG,
          name: "Fresh",
          description: null,
          priority: "low",
        },
      ],
      [{ id: PROJECT }],
      [],
      [{ maxPos: null }],
      [{ id: "task-1", title: "Fresh", position: 0 }],
    );

    await expect(
      generateDailyTasks(USER, ORG, PROJECT, "2026-12-04"),
    ).rejects.toThrow("audit_logs down");
  });
});
