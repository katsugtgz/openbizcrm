import { isValidElement, type ReactElement, type ReactNode } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTheme } from "next-themes";

/**
 * PR #25 batch 6 findings: browser bar color, error logging by the error
 * boundary, POS product card markup, proyek and login page copy that depends
 * on role/mode, and the course card shared by /lms and /pelatihan. Server
 * reads are replaced by spies.
 */
const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  listProjects: vi.fn(),
  listCompanies: vi.fn(),
  listCourses: vi.fn(),
  listMaterials: vi.fn(),
  listCompletions: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => null,
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT;${url}`);
  },
}));
vi.mock("@/lib/auth", () => ({ session: { getSession: wire.getSession } }));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: wire.resolveSessionIds,
}));
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  // hasRole stays real: the proyek page's role rules are under test.
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: wire.requireOrgRole,
}));
vi.mock("@/lib/repos/project-repo", () => ({
  listProjects: wire.listProjects,
}));
vi.mock("@/lib/repos/crm-repo", () => ({
  listCompanies: wire.listCompanies,
}));
vi.mock("@/lib/review/service", () => ({
  listCourses: wire.listCourses,
  listMaterials: wire.listMaterials,
  listCompletions: wire.listCompletions,
}));
vi.mock("@/app/(app)/proyek/project-dialogs", () => ({
  NewProjectDialog: () => null,
  ProjectStatusSelect: () => null,
}));
vi.mock("@/app/(app)/pelatihan/actions", () => ({
  completeCourseAction: vi.fn(),
  addMaterialAction: vi.fn(),
  createCourseAction: vi.fn(),
}));
vi.mock("@/app/(app)/pos/actions", () => ({ checkoutAction: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@workos-inc/authkit-nextjs", () => ({ getSignInUrl: vi.fn() }));
vi.mock("@/app/actions/fake-sign-in", () => ({
  fakeSignInAction: vi.fn(),
}));

import AppError from "@/app/(app)/error";
import LmsPage from "@/app/(app)/lms/page";
import PelatihanPage from "@/app/(app)/pelatihan/page";
import ProyekPage from "@/app/(app)/proyek/page";
import { ProductGrid } from "@/app/(app)/pos/product-grid";
import { ThemeProvider } from "@/components/theme-provider";

const USER = {
  id: "user-1",
  email: "budi@contoh.co.id",
  firstName: "Budi",
  lastName: "Owner",
  sessionId: "sess-1",
  organizationId: "org-1",
};
const SELF = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";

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

beforeEach(() => {
  vi.clearAllMocks();
  wire.getSession.mockResolvedValue(USER);
  wire.resolveSessionIds.mockResolvedValue({ userId: SELF, orgId: ORG });
  wire.requireOrgRole.mockResolvedValue({ role: "member" });
  wire.listProjects.mockResolvedValue([]);
  wire.listCompanies.mockResolvedValue([]);
});

describe("browser bar color", () => {
  const tags: HTMLMetaElement[] = [];

  beforeEach(() => {
    // Next renders one meta per OS scheme. The current OS is dark.
    for (const [scheme, color] of [
      ["light", "#f5f5f7"],
      ["dark", "#111113"],
    ] as const) {
      const tag = document.createElement("meta");
      tag.name = "theme-color";
      tag.media = `(prefers-color-scheme: ${scheme})`;
      tag.content = color;
      document.head.append(tag);
      tags.push(tag);
    }
    // jsdom has no matchMedia, which next-themes listens to.
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) => ({
        matches: query.includes("dark"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      }),
      configurable: true,
    });
  });

  afterEach(() => {
    tags.splice(0).forEach((tag) => tag.remove());
    delete (window as { matchMedia?: unknown }).matchMedia;
    document.documentElement.classList.remove("dark");
    localStorage.removeItem("theme");
  });

  it("fills every theme-color tag, so an OS scheme flip cannot bring back the server color", async () => {
    const Probe = () => {
      const { setTheme } = useTheme();
      return <button onClick={() => setTheme("dark")}>Pakai gelap</button>;
    };
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Pakai gelap" }));

    await waitFor(() =>
      expect(tags.map((tag) => tag.content)).toEqual(["#111113", "#111113"]),
    );
  });
});

describe("app error boundary", () => {
  it("logs the failure of the page it replaces", () => {
    const failure = new Error("boom");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    render(<AppError error={failure} retry={vi.fn()} />);

    expect(log).toHaveBeenCalledWith(failure);
    log.mockRestore();
  });
});

describe("POS product cards", () => {
  it("keep only phrasing content inside <button>", () => {
    render(
      <ProductGrid
        products={[
          { id: "p1", name: "Kopi", sku: "K-1", price: 5000, stockQty: 2 },
        ]}
        today="2026-11-29"
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Tambah Kopi ke keranjang, stok 2" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Checkout" }));

    const flowContent =
      "div, p, ul, ol, li, h1, h2, h3, h4, h5, h6, table, section, article, blockquote, pre, dl, form";
    const buttons = [...document.querySelectorAll("button")];
    expect(buttons.length).toBeGreaterThan(3);
    for (const button of buttons) {
      expect(button.querySelectorAll(flowContent)).toHaveLength(0);
    }
  });
});

describe("proyek page, empty list", () => {
  const emptyDescription = () =>
    screen.getByText("Belum ada proyek").nextElementSibling;

  async function renderAs(role: "member" | "admin" | "owner") {
    wire.requireOrgRole.mockResolvedValue({ role });
    render((await awaitServerComponents(await ProyekPage())) as ReactElement);
  }

  it("member: no create instruction, because the server would reject it", async () => {
    await renderAs("member");

    expect(emptyDescription()).toHaveTextContent(
      "Belum ada proyek di organisasi ini.",
    );
    expect(emptyDescription()).not.toHaveTextContent("Buat proyek baru");
  });

  it.each(["admin", "owner"] as const)(
    "%s: create instruction",
    async (role) => {
      await renderAs(role);

      expect(emptyDescription()).toHaveTextContent(
        "Buat proyek baru untuk mulai mengatur tugas, jadwal, dan timesheet tim.",
      );
    },
  );
});

describe("course pages", () => {
  const card = (title: string) =>
    screen.getByText(title).closest('[data-slot="card"]') as HTMLElement;

  beforeEach(() => {
    wire.listCourses.mockResolvedValue([
      {
        id: "c-1",
        orgId: ORG,
        title: "Dasar CRM",
        description: "Untuk tim sales",
        createdBy: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
      {
        id: "c-2",
        orgId: ORG,
        title: "Penulisan Proposal",
        description: null,
        createdBy: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
    ]);
    wire.listMaterials.mockImplementation(async (_orgId: string, courseId) =>
      courseId === "c-1"
        ? [
            {
              id: "m-1",
              orgId: ORG,
              courseId,
              title: "Bab 1",
              content: "Baris satu",
              createdAt: new Date(),
            },
          ]
        : [],
    );
    wire.listCompletions.mockResolvedValue([{ courseId: "c-2" }]);
  });

  async function renderPage(page: () => Promise<ReactNode>) {
    render((await page()) as ReactElement);
  }

  it.each([
    ["lms", LmsPage],
    ["pelatihan", PelatihanPage],
  ])(
    "%s page draws every course through the shared course card",
    async (_name, page) => {
      await renderPage(page);

      const open = card("Dasar CRM");
      expect(within(open).getByText("Untuk tim sales")).toBeInTheDocument();
      const bab = within(open).getByText("Bab 1").closest("details");
      expect(bab).toHaveTextContent("Baris satu");
      expect(
        within(open).getByRole("button", { name: "Tandai Selesai" }),
      ).toBeInTheDocument();

      const finished = card("Penulisan Proposal");
      expect(within(finished).getByText("Selesai")).toBeInTheDocument();
      expect(
        within(finished).queryByRole("button", { name: "Tandai Selesai" }),
      ).toBeNull();
    },
  );

  it.each([
    ["lms", LmsPage],
    ["pelatihan", PelatihanPage],
  ])(
    "%s page exposes every course title as a level-two heading",
    async (_name, page) => {
      await renderPage(page);

      expect(
        screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
      ).toEqual(["Dasar CRM", "Penulisan Proposal"]);
    },
  );

  it("lms leaves management actions to /pelatihan", async () => {
    await renderPage(LmsPage);

    expect(screen.queryByRole("button", { name: "Materi" })).toBeNull();
  });

  it("pelatihan adds material from the same card", async () => {
    await renderPage(PelatihanPage);

    expect(screen.getAllByRole("button", { name: "Materi" })).toHaveLength(2);
  });
});

describe("login page footer", () => {
  const saved = process.env.AUTH_FAKE;

  afterEach(() => {
    process.env.AUTH_FAKE = saved;
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function renderLogin(fakeMode: boolean) {
    process.env.AUTH_FAKE = fakeMode ? "1" : "";
    // Whatever this machine has set, WorkOS must read as not configured, so
    // the real-auth case below does not depend on ambient env.
    for (const name of [
      "WORKOS_API_KEY",
      "WORKOS_CLIENT_ID",
      "WORKOS_COOKIE_PASSWORD",
      "NEXT_PUBLIC_WORKOS_REDIRECT_URI",
    ]) {
      vi.stubEnv(name, "");
    }
    vi.resetModules();
    const { default: LoginPage } = await import("@/app/login/page");
    render((await awaitServerComponents(LoginPage())) as ReactElement);
  }

  it("demo mode: says the session is open instead of encrypted", async () => {
    await renderLogin(true);

    expect(screen.getByText(/^Mode demo:/)).toBeInTheDocument();
    expect(screen.queryByText(/terenkripsi|server organisasi/)).toBeNull();
  });

  it("real auth: makes no claim about where the data is stored", async () => {
    await renderLogin(false);

    // WorkOS is stubbed to empty in renderLogin, so nobody can sign in here.
    expect(
      screen.getByText(/Autentikasi WorkOS belum dikonfigurasi/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Tidak bisa masuk? Hubungi administrator organisasi Anda.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/terenkripsi|server organisasi|terlindungi|\baman\b/),
    ).toBeNull();
  });
});
