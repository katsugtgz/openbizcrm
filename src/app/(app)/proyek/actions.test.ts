import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError } from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";

const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  revalidatePath: vi.fn(),
  createTask: vi.fn(),
  reorderTask: vi.fn(),
  createTaskTemplate: vi.fn(),
  deleteTaskTemplate: vi.fn(),
  generateDailyTasks: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: wire.revalidatePath,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT;${url}`);
  },
}));
vi.mock("@/lib/auth", () => ({
  session: { getSession: wire.getSession },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: wire.resolveSessionIds,
}));
vi.mock("@/lib/repos/project-repo", () => ({
  createProject: vi.fn(),
  updateProject: vi.fn(),
  deleteProject: vi.fn(),
}));
vi.mock("@/lib/tasks/service", () => ({
  createTask: wire.createTask,
  updateTask: vi.fn(),
  deleteTask: vi.fn(),
  reorderTask: wire.reorderTask,
  createTaskTemplate: wire.createTaskTemplate,
  deleteTaskTemplate: wire.deleteTaskTemplate,
  generateDailyTasks: wire.generateDailyTasks,
}));
vi.mock("@/lib/timesheet/service", () => ({
  startTimer: vi.fn(),
  stopTimer: vi.fn(),
}));

import {
  createTaskAction,
  createTemplateAction,
  deleteTemplateAction,
  generateTodayAction,
  reorderTaskAction,
} from "./actions";

const USER = "22222222-2222-4222-8222-222222222222";
const ORG = "11111111-1111-4111-8111-111111111111";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const TEMPLATE = "44444444-4444-4444-8444-444444444444";
const TASK = "55555555-5555-4555-8555-555555555555";

beforeEach(() => {
  vi.clearAllMocks();
  wire.getSession.mockResolvedValue({
    id: "seed-owner-1",
    email: "owner@contoh.co.id",
    sessionId: "fake-session",
  });
  wire.resolveSessionIds.mockResolvedValue({
    userId: USER,
    orgId: ORG,
    role: "owner",
  });
});

describe("proyek server actions", () => {
  it("redirects unauthenticated callers to /login", async () => {
    wire.getSession.mockResolvedValue(null);
    await expect(generateTodayAction(PROJECT)).rejects.toThrow(
      "NEXT_REDIRECT;/login",
    );
    expect(wire.generateDailyTasks).not.toHaveBeenCalled();
  });

  it("generateTodayAction delegates to generateDailyTasks with WIB date and revalidates", async () => {
    wire.generateDailyTasks.mockResolvedValue({ created: 2 });

    await expect(generateTodayAction(PROJECT)).resolves.toEqual({
      ok: true,
      created: 2,
    });

    expect(wire.generateDailyTasks).toHaveBeenCalledWith(
      USER,
      ORG,
      PROJECT,
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    );
    expect(wire.revalidatePath).toHaveBeenCalledWith(`/proyek/${PROJECT}`);
  });

  it("generateTodayAction returns clean error and skips revalidatePath on failure", async () => {
    wire.generateDailyTasks.mockRejectedValue(
      new ValidationError("Belum ada template tugas."),
    );

    await expect(generateTodayAction(PROJECT)).resolves.toEqual({
      ok: false,
      created: 0,
      error: "Belum ada template tugas.",
    });
    expect(wire.revalidatePath).not.toHaveBeenCalled();
  });

  it("createTemplateAction delegates to createTaskTemplate and handles ValidationError", async () => {
    wire.createTaskTemplate.mockResolvedValue({ id: TEMPLATE });
    const fd = new FormData();
    fd.set("name", "Daily standup");
    fd.set("priority", "high");

    await expect(createTemplateAction(fd)).resolves.toEqual({ ok: true });
    expect(wire.createTaskTemplate).toHaveBeenCalledWith(USER, ORG, {
      name: "Daily standup",
      priority: "high",
    });
    expect(wire.revalidatePath).toHaveBeenCalledWith("/proyek/harian");

    vi.clearAllMocks();
    wire.getSession.mockResolvedValue({ id: "seed-owner-1" });
    wire.resolveSessionIds.mockResolvedValue({
    userId: USER,
    orgId: ORG,
    role: "owner",
  });
    wire.createTaskTemplate.mockRejectedValue(
      new ValidationError("Nama template wajib diisi."),
    );
    const badFd = new FormData();
    badFd.set("name", "  ");
    await expect(createTemplateAction(badFd)).resolves.toEqual({
      ok: false,
      error: "Nama template wajib diisi.",
    });
    expect(wire.revalidatePath).not.toHaveBeenCalled();
  });

  it("deleteTemplateAction delegates to deleteTaskTemplate and maps NotFoundError", async () => {
    wire.deleteTaskTemplate.mockResolvedValue(undefined);
    await expect(deleteTemplateAction(TEMPLATE)).resolves.toEqual({ ok: true });
    expect(wire.deleteTaskTemplate).toHaveBeenCalledWith(USER, ORG, TEMPLATE);
    expect(wire.revalidatePath).toHaveBeenCalledWith("/proyek/harian");

    vi.clearAllMocks();
    wire.getSession.mockResolvedValue({ id: "seed-owner-1" });
    wire.resolveSessionIds.mockResolvedValue({
    userId: USER,
    orgId: ORG,
    role: "owner",
  });
    wire.deleteTaskTemplate.mockRejectedValue(
      new NotFoundError("Template tugas tidak ditemukan."),
    );
    await expect(deleteTemplateAction(TEMPLATE)).resolves.toEqual({
      ok: false,
      error: "Template tugas tidak ditemukan.",
    });
    expect(wire.revalidatePath).not.toHaveBeenCalled();
  });

  it("createTaskAction normalizes empty dueDate to null and delegates validation", async () => {
    wire.createTask.mockResolvedValue({ id: TASK });
    const fd = new FormData();
    fd.set("projectId", PROJECT);
    fd.set("title", "Setup CI");
    fd.set("priority", "urgent");
    fd.set("dueDate", "");

    await expect(createTaskAction(fd)).resolves.toEqual({ ok: true });
    expect(wire.createTask).toHaveBeenCalledWith(USER, ORG, PROJECT, {
      title: "Setup CI",
      priority: "urgent",
      dueDate: null,
    });
    expect(wire.revalidatePath).toHaveBeenCalledWith(`/proyek/${PROJECT}`);
  });

  it("reorderTaskAction clamps negative and fractional index before calling reorderTask", async () => {
    wire.reorderTask.mockResolvedValue(undefined);

    await expect(
      reorderTaskAction(PROJECT, TASK, "done", -2.7),
    ).resolves.toEqual({ ok: true });
    expect(wire.reorderTask).toHaveBeenCalledWith(USER, ORG, TASK, "done", 0);

    await expect(
      reorderTaskAction(PROJECT, TASK, "review", 2.9),
    ).resolves.toEqual({ ok: true });
    expect(wire.reorderTask).toHaveBeenCalledWith(
      USER,
      ORG,
      TASK,
      "review",
      2,
    );
    expect(wire.revalidatePath).toHaveBeenCalledWith(`/proyek/${PROJECT}`);
  });
});
