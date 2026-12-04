import { isValidElement, type ReactElement, type ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrgScopeError } from "@/lib/org-scope";

const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  listMembers: vi.fn(),
  listForms: vi.fn(),
  listPeriods: vi.fn(),
  listMyAssignments: vi.fn(),
  listResponsesForPeriod: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT;${url}`);
  },
}));
vi.mock("@/lib/auth", () => ({ session: { getSession: wire.getSession } }));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: wire.resolveSessionIds,
}));
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: wire.requireOrgRole,
}));
vi.mock("@/lib/repos/member-repo", () => ({
  listMembers: wire.listMembers,
}));
vi.mock("@/lib/review/service", () => ({
  listForms: wire.listForms,
  listPeriods: wire.listPeriods,
  listMyAssignments: wire.listMyAssignments,
  listResponsesForPeriod: wire.listResponsesForPeriod,
}));
vi.mock("./actions", () => ({
  assignReviewersAction: vi.fn(),
  closeFormAction: vi.fn(),
  closePeriodAction: vi.fn(),
  createFormAction: vi.fn(),
  createPeriodAction: vi.fn(),
  publishFormAction: vi.fn(),
  submitResponseAction: vi.fn(),
}));

import { AggregateSection } from "./aggregate-section";
import PenilaianPage from "./page";

const USER = {
  id: "user-1",
  email: "budi@contoh.co.id",
  firstName: "Budi",
  lastName: "Owner",
  sessionId: "sess-1",
  organizationId: "org-1",
};
const SELF = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111112";
const ORG = "22222222-2222-4222-8222-222222222222";
const FORM_ID = "33333333-3333-4333-8333-333333333331";
const PERIOD_ID = "44444444-4444-4444-8444-444444444441";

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
  if (
    typeof type === "function" &&
    type.constructor.name === "AsyncFunction"
  ) {
    const fn = type as (p: Record<string, unknown>) => Promise<ReactNode>;
    return awaitServerComponents(await fn(props));
  }
  return { ...element, props };
}

beforeEach(() => {
  vi.clearAllMocks();
  wire.getSession.mockResolvedValue(USER);
  wire.resolveSessionIds.mockResolvedValue({
    userId: SELF,
    orgId: ORG,
    role: "member",
  });
  wire.requireOrgRole.mockResolvedValue({ role: "member" });
  wire.listForms.mockResolvedValue([
    {
      id: FORM_ID,
      orgId: ORG,
      title: "Review Q4",
      description: null,
      status: "active",
      slug: "review-q4",
      fields: [{ key: "skor", label: "Skor", type: "number", required: true }],
      createdBy: SELF,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
  ]);
  wire.listPeriods.mockResolvedValue([
    {
      id: PERIOD_ID,
      orgId: ORG,
      formId: FORM_ID,
      title: "Periode Q4",
      status: "open",
      startDate: null,
      endDate: null,
      results: null,
      createdBy: SELF,
      createdAt: new Date("2026-01-02T00:00:00Z"),
    },
  ]);
  wire.listMembers.mockResolvedValue([
    { user: { id: SELF, email: "budi@contoh.co.id", name: "Budi" } },
    { user: { id: OTHER, email: "siti@contoh.co.id", name: "Siti" } },
  ]);
  wire.listMyAssignments.mockResolvedValue([]);
  wire.listResponsesForPeriod.mockResolvedValue([
    {
      assignment: { revieweeUserId: OTHER },
      response: { answers: { skor: 4 } },
    },
  ]);
});

describe("PenilaianPage & AggregateSection", () => {
  it("redirects to /dashboard when resolveSessionIds returns null", async () => {
    wire.resolveSessionIds.mockResolvedValueOnce(null);

    await expect(PenilaianPage()).rejects.toThrow("NEXT_REDIRECT;/dashboard");
  });

  it("member renders /penilaian cleanly without crashing, hides admin aggregate, and skips listMembers", async () => {
    wire.requireOrgRole.mockImplementation(async (_u, _o, required) => {
      if (required === "admin") {
        throw new OrgScopeError("INSUFFICIENT_ROLE", "Admin required");
      }
      return { role: "member" };
    });

    const tree = await awaitServerComponents(await PenilaianPage());
    render(tree as ReactElement);

    expect(screen.getByText("Penilaian 360")).toBeInTheDocument();
    expect(screen.queryByText("Agregat per Reviewee (Admin)")).toBeNull();
    expect(wire.listMembers).not.toHaveBeenCalled();
    expect(wire.listForms).toHaveBeenCalledTimes(1);
    expect(wire.listPeriods).toHaveBeenCalledTimes(1);
  });

  it("AggregateSection returns null for INSUFFICIENT_ROLE and rethrows NO_MEMBERSHIP", async () => {
    wire.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("INSUFFICIENT_ROLE", "Admin required"),
    );
    await expect(
      AggregateSection({ orgId: ORG, userId: SELF }),
    ).resolves.toBeNull();

    wire.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("NO_MEMBERSHIP", "Bukan anggota"),
    );
    await expect(
      AggregateSection({ orgId: ORG, userId: SELF }),
    ).rejects.toThrow(OrgScopeError);
  });

  it("admin renders AggregateSection and fetches forms, periods, and members once each", async () => {
    wire.resolveSessionIds.mockResolvedValue({
      userId: SELF,
      orgId: ORG,
      role: "admin",
    });
    wire.requireOrgRole.mockResolvedValue({ role: "admin" });

    const tree = await awaitServerComponents(await PenilaianPage());
    render(tree as ReactElement);

    expect(
      screen.getByText("Agregat per Reviewee (Admin)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Siti")).toBeInTheDocument();
    expect(wire.listForms).toHaveBeenCalledTimes(1);
    expect(wire.listPeriods).toHaveBeenCalledTimes(1);
    expect(wire.listMembers).toHaveBeenCalledTimes(1);
    expect(wire.listResponsesForPeriod).toHaveBeenCalledTimes(1);
  });
});
