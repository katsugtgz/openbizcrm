import { render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  getProject: vi.fn(),
  listProjectTasks: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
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
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: wire.requireOrgRole,
}));
vi.mock("@/lib/repos/project-repo", () => ({
  getProject: wire.getProject,
}));
vi.mock("@/lib/tasks/service", () => ({
  listProjectTasks: wire.listProjectTasks,
}));
vi.mock("./task-board", () => ({
  TaskBoard: () => <div data-testid="task-board" />,
}));
vi.mock("./gantt", () => ({
  GanttChart: () => <div data-testid="gantt-chart" />,
}));
vi.mock("../project-dialogs", () => ({
  ProjectStatusSelect: () => <div data-testid="status-select" />,
  DeleteProjectButton: () => <button type="button">Hapus</button>,
}));
vi.mock("./task-dialogs", () => ({
  NewTaskDialog: () => <button type="button">Task Baru</button>,
  GenerateTodayButton: () => <button type="button">Generate Hari Ini</button>,
}));

import ProjectDetailPage from "./page";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";

async function awaitServerComponents(node: ReactNode): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(awaitServerComponents));
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<Record<string, unknown>>;
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(element.props)) {
    props[key] = Array.isArray(value)
      ? await Promise.all(value.map(awaitServerComponents))
      : isValidElement(value)
        ? await awaitServerComponents(value)
        : value;
  }
  const { type } = element;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
    const fn = type as (p: Record<string, unknown>) => Promise<ReactNode>;
    return awaitServerComponents(await fn(props));
  }
  return { ...element, props };
}

async function renderPage() {
  const tree = await ProjectDetailPage({
    params: Promise.resolve({ projectId: PROJECT }),
  });
  return render((await awaitServerComponents(tree)) as ReactElement);
}

beforeEach(() => {
  vi.clearAllMocks();
  wire.getSession.mockResolvedValue({ id: "user_1" });
  wire.resolveSessionIds.mockResolvedValue({
    userId: USER,
    orgId: ORG,
    role: "member",
  });
  wire.getProject.mockResolvedValue({
    id: PROJECT,
    orgId: ORG,
    clientCompanyId: null,
    name: "Implementasi ERP",
    code: "PRJ-001",
    status: "active",
    createdAt: new Date("2026-12-01T00:00:00Z"),
  });
  wire.listProjectTasks.mockResolvedValue([]);
});

describe("ProjectDetailPage admin gating", () => {
  it("hides ProjectStatusSelect and DeleteProjectButton for members", async () => {
    wire.resolveSessionIds.mockResolvedValue({
      userId: USER,
      orgId: ORG,
      role: "member",
    });

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Generate Hari Ini" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("status-select")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Hapus" }),
    ).not.toBeInTheDocument();
  });

  it("shows ProjectStatusSelect and DeleteProjectButton for admins", async () => {
    wire.resolveSessionIds.mockResolvedValue({
      userId: USER,
      orgId: ORG,
      role: "admin",
    });

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Generate Hari Ini" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("status-select")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hapus" })).toBeInTheDocument();
  });
});
