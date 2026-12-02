import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { Employee } from "@/lib/repos/hrm-repo";

/**
 * Halaman direktori karyawan: kartu statistik menghitung seluruh organisasi
 * lewat agregat, sedangkan tabel tetap dibatasi. Bacaan server diganti spy.
 */
const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  listEmployees: vi.fn(),
  getEmployeeStats: vi.fn(),
  getOrgWaNotifyEnabled: vi.fn(),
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
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  // hasRole stays real: aturan visibilitas toggle di halaman yang diuji.
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: wire.requireOrgRole,
}));
vi.mock("@/lib/repos/hrm-repo", () => ({
  // Batas 2, bukan 500: tabel 500 baris lambat dirender di jsdom, logika
  // pemotongannya sama.
  EMPLOYEE_LIST_DEFAULT_LIMIT: 2,
  listEmployees: wire.listEmployees,
  getEmployeeStats: wire.getEmployeeStats,
}));
vi.mock("@/lib/repos/org-repo", () => ({
  getOrgWaNotifyEnabled: wire.getOrgWaNotifyEnabled,
}));
vi.mock("@/app/(app)/karyawan/actions", () => ({
  toggleOrgWaNotifyAction: vi.fn(),
}));
vi.mock("@/app/(app)/karyawan/toasts", () => ({
  KaryawanToasts: () => null,
}));

import KaryawanPage from "@/app/(app)/karyawan/page";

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

const employee = (n: number): Employee => ({
  id: `emp-${n}`,
  orgId: ORG,
  branchId: null,
  userId: null,
  departmentId: null,
  positionId: null,
  employeeNo: `EMP-${String(n).padStart(3, "0")}`,
  name: `Karyawan ${n}`,
  status: n % 10 === 0 ? "resigned" : "active",
  taxStatus: "TK0",
  baseSalary: 5000000,
  bankName: null,
  bankAccount: null,
  phone: null,
  waNotifyOptIn: false,
  hireDate: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
});

/**
 * jsdom hanya merender seperti klien, dan renderer klien menolak komponen
 * server async. Seperti RSC: tiap komponen async ditunggu dulu, lalu pohon
 * hasilnya yang dirender.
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

/** Kartu statistik: elemen terdalam yang memuat label, angka, dan sublabelnya. */
const statCard = (label: string) =>
  screen.getByText(label).closest(".group") as HTMLElement;

async function renderPage(role: "member" | "admin" | "owner" = "member") {
  wire.requireOrgRole.mockResolvedValue({ role });
  const page = await KaryawanPage({ searchParams: Promise.resolve({}) });
  return render((await awaitServerComponents(page)) as ReactElement);
}

beforeEach(() => {
  vi.clearAllMocks();
  wire.getSession.mockResolvedValue(USER);
  wire.resolveSessionIds.mockResolvedValue({ userId: SELF, orgId: ORG });
  wire.requireOrgRole.mockResolvedValue({ role: "member" });
  wire.listEmployees.mockResolvedValue([]);
  wire.getEmployeeStats.mockResolvedValue({ total: 0, active: 0, inactive: 0 });
  wire.getOrgWaNotifyEnabled.mockResolvedValue(false);
});

describe("karyawan page", () => {
  it("stat cards count the whole organisation while the list stops at its limit", async () => {
    // 743 karyawan; daftar hanya membawa beberapa pertama (+1 baris pemeriksa).
    wire.listEmployees.mockResolvedValue([
      employee(1),
      employee(2),
      employee(3),
    ]);
    wire.getEmployeeStats.mockResolvedValue({
      total: 743,
      active: 700,
      inactive: 43,
    });

    await renderPage();

    const expected: [label: string, value: string, sublabel: string][] = [
      ["Total Karyawan", "743", "Seluruh organisasi, daftar 500 pertama"],
      ["Karyawan Aktif", "700", "Status kerja berjalan"],
      ["Nonaktif / Resign", "43", "Nonaktif atau ditangguhkan"],
    ];
    for (const [label, value, sublabel] of expected) {
      const card = statCard(label);
      expect(within(card).getByText(value)).toBeInTheDocument();
      expect(within(card).getByText(sublabel)).toBeInTheDocument();
    }
    // Baris pemeriksa ke-3 tidak ditampilkan.
    expect(document.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(
      screen.getByText(
        "Menampilkan 500 karyawan pertama (batas baca) — paginasi menyusul.",
      ),
    ).toBeInTheDocument();
    expect(wire.getEmployeeStats).toHaveBeenCalledWith(ORG);
    expect(wire.listEmployees).toHaveBeenCalledWith(ORG, { limit: 3 });
  });

  it("member: directory and header without the organisation-wide WhatsApp toggle", async () => {
    await renderPage("member");

    expect(
      screen.getByRole("heading", { level: 1, name: "Karyawan" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Belum ada karyawan")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Notifikasi WA HR/ }),
    ).not.toBeInTheDocument();
    expect(wire.getOrgWaNotifyEnabled).not.toHaveBeenCalled();
  });

  it("admin: the WhatsApp toggle states its own state in the label", async () => {
    wire.getOrgWaNotifyEnabled.mockResolvedValue(true);
    const first: RenderResult = await renderPage("admin");

    // Label menyebut keadaan; aria-pressed akan mengulang hal yang sama.
    const toggle = screen.getByRole("button", {
      name: "Notifikasi WA HR: Aktif",
    });
    expect(toggle).not.toHaveAttribute("aria-pressed");
    // Menekan tombol saat aktif = mematikan.
    expect(
      toggle.closest("form")?.querySelector('input[name="waNotifyEnabled"]'),
    ).toHaveProperty("value", "false");

    first.unmount();
    wire.getOrgWaNotifyEnabled.mockResolvedValue(false);
    await renderPage("admin");
    expect(
      screen.getByRole("button", { name: "Notifikasi WA HR: Nonaktif" }),
    ).not.toHaveAttribute("aria-pressed");
  });
});
