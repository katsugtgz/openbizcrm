import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { CrmCompany } from "@/lib/repos/crm-repo";

/**
 * CRM board page: the company chip rail and the company list in the new-deal
 * dialog stop at the list limit, and the page announces the cut. Server reads
 * are replaced with spies.
 */
const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  listCompanies: vi.fn(),
  countDealsByCompany: vi.fn(),
  getOrCreateDefaultPipeline: vi.fn(),
  listDeals: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => null,
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT;${url}`);
  },
}));
vi.mock("@/lib/auth", () => ({
  session: { getSession: wire.getSession, signOut: vi.fn() },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: wire.resolveSessionIds,
}));
vi.mock("@/lib/org-scope", () => ({
  requireOrgRole: wire.requireOrgRole,
}));
vi.mock("@/lib/repos/crm-repo", () => ({
  // Limit 2, not 500: the slicing logic is the same.
  CRM_LIST_DEFAULT_LIMIT: 2,
  listCompanies: wire.listCompanies,
}));
vi.mock("@/lib/deals/service", () => ({
  countDealsByCompany: wire.countDealsByCompany,
  getOrCreateDefaultPipeline: wire.getOrCreateDefaultPipeline,
  listDeals: wire.listDeals,
}));
// The board and the dialog are client components with their own tests; the
// stubs only show what the page hands them.
vi.mock("@/app/(app)/crm/deal-board", () => ({
  DealBoard: ({ deals }: { deals: { id: string; title: string }[] }) => (
    <ul>
      {deals.map((d) => (
        <li key={d.id}>{d.title}</li>
      ))}
    </ul>
  ),
}));
vi.mock("@/app/(app)/crm/new-deal-dialog", () => ({
  NewDealDialog: ({
    companies,
  }: {
    companies: { id: string; name: string }[];
  }) => <p>{companies.map((c) => c.name).join("|")}</p>,
}));

import CrmPage from "@/app/(app)/crm/page";

const USER = {
  id: "user_workos_1",
  email: "budi@contoh.co.id",
  firstName: "Budi",
  lastName: "Owner",
  sessionId: "sess-1",
  organizationId: "org_workos_1",
};
const SELF = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const NAMES = ["PT Alpha", "PT Beta", "PT Gamma"];

const company = (n: number): CrmCompany => ({
  id: `co-${n}`,
  orgId: ORG,
  name: NAMES[n - 1],
  industry: null,
  ownerUserId: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
});

/**
 * jsdom only renders like a client, and the client renderer rejects async
 * server components. Like RSC: every async component is awaited first, then
 * the resulting tree is rendered.
 */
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
    const render = type as (p: Record<string, unknown>) => Promise<ReactNode>;
    return awaitServerComponents(await render(props));
  }
  return { ...element, props };
}

async function renderPage() {
  const page = await CrmPage({ searchParams: Promise.resolve({}) });
  return render((await awaitServerComponents(page)) as ReactElement);
}

/** Company chips in the rail above the board. */
const chips = () => document.querySelectorAll('a[href^="/crm?company="]');

beforeEach(() => {
  vi.clearAllMocks();
  wire.getSession.mockResolvedValue(USER);
  wire.resolveSessionIds.mockResolvedValue({ userId: SELF, orgId: ORG });
  wire.requireOrgRole.mockResolvedValue({ role: "member" });
  wire.listCompanies.mockResolvedValue([]);
  wire.countDealsByCompany.mockResolvedValue(new Map());
  wire.getOrCreateDefaultPipeline.mockResolvedValue({
    pipeline: { id: "pipeline-1" },
    stages: [],
  });
  wire.listDeals.mockResolvedValue([]);
});

describe("CRM page", () => {
  it("company chips and the new-deal list stop at the list limit and the page says so", async () => {
    // Limit is mocked to 2: three companies means one is cut off.
    wire.listCompanies.mockResolvedValue([company(1), company(2), company(3)]);

    await renderPage();

    // The page asks for limit + 1 rows to detect that more exist.
    expect(wire.listCompanies).toHaveBeenCalledWith(ORG, 3);
    expect(chips()).toHaveLength(2);
    expect(screen.getByText("PT Alpha")).toBeInTheDocument();
    expect(screen.queryByText("PT Gamma")).not.toBeInTheDocument();
    expect(screen.getByText("PT Alpha|PT Beta")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Menampilkan 2 perusahaan pertama (batas baca) — paginasi menyusul.",
      ),
    ).toBeInTheDocument();
  });

  it("exactly the limit of companies is a complete list, so no truncation notice", async () => {
    wire.listCompanies.mockResolvedValue([company(1), company(2)]);

    await renderPage();

    expect(chips()).toHaveLength(2);
    expect(screen.getByText("PT Beta")).toBeInTheDocument();
    expect(screen.getByText("PT Alpha|PT Beta")).toBeInTheDocument();
    expect(
      screen.queryByText(/Menampilkan 2 perusahaan pertama/),
    ).not.toBeInTheDocument();
  });
});
