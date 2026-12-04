import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { jakartaDateISO } from "@/lib/attendance/rules";

/**
 * Angka ringkasan dashboard: apa yang dibaca pengguna di kartu KPI. Bacaan
 * server menyentuh database, jadi diganti spy.
 */
const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  getOrg: vi.fn(),
  getEmployeeStats: vi.fn(),
  countPresentToday: vi.fn(),
  countPendingLeaves: vi.fn(),
  listProjects: vi.fn(),
  countProjects: vi.fn(),
  countActiveProjects: vi.fn(),
  getDealStats: vi.fn(),
  listDeals: vi.fn(),
  listInvoices: vi.fn(),
  getInvoiceStats: vi.fn(),
  listAnnouncements: vi.fn(),
  financialReports: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  session: { getSession: wire.getSession, signOut: vi.fn() },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: wire.resolveSessionIds,
}));
vi.mock("@/lib/repos/org-repo", () => ({ getOrg: wire.getOrg }));
vi.mock("@/lib/repos/hrm-repo", () => ({
  getEmployeeStats: wire.getEmployeeStats,
  countPresentToday: wire.countPresentToday,
}));
vi.mock("@/lib/leave/repo", () => ({
  countPendingLeaves: wire.countPendingLeaves,
}));
vi.mock("@/lib/repos/project-repo", () => ({
  listProjects: wire.listProjects,
  countProjects: wire.countProjects,
  countActiveProjects: wire.countActiveProjects,
}));
vi.mock("@/lib/repos/crm-repo", () => ({
  listDeals: wire.listDeals,
  getDealStats: wire.getDealStats,
}));
vi.mock("@/lib/invoicing/service", () => ({
  listInvoices: wire.listInvoices,
  getInvoiceStats: wire.getInvoiceStats,
}));
vi.mock("@/lib/review/service", () => ({
  listAnnouncements: wire.listAnnouncements,
}));
vi.mock("@/lib/accounting/service", () => ({
  financialReports: wire.financialReports,
}));

import DashboardPage from "@/app/(app)/dashboard/page";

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

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

const invoice = (
  id: string,
  status: string,
  total = 1000,
  createdAt = hoursAgo(1),
) => ({
  id,
  orgId: ORG,
  companyId: "c1",
  invoiceNumber: `INV-${id}`,
  status,
  issueDate: "2026-11-01",
  dueDate: "2026-11-30",
  subtotal: total,
  taxAmount: 0,
  total,
  paidAmount: 0,
  createdAt,
});
const deal = (
  id: string,
  value: number,
  createdAt = hoursAgo(1),
  status = "open",
) => ({
  id,
  orgId: ORG,
  pipelineId: "p1",
  stageId: "s1",
  companyId: "c1",
  title: `Deal ${id}`,
  value,
  status,
  createdAt,
});
const announcement = (id: string, createdAt: Date) => ({
  id,
  orgId: ORG,
  title: `Pengumuman ${id}`,
  body: `Isi pengumuman ${id}`,
  createdBy: SELF,
  createdAt,
});
const dealStats = (open = { count: 0, value: 0 }) => ({
  open,
  won: { count: 0, value: 0 },
  lost: { count: 0, value: 0 },
});

/** Kartu KPI: elemen terdalam yang memuat label, angka, dan sublabelnya. */
const card = (label: string) =>
  screen.getByText(label).closest(".group") as HTMLElement;
/** Kotak angka kecil di kartu Kesehatan Penjualan (label + satu angka). */
const box = (label: string) =>
  screen.getByText(label).parentElement as HTMLElement;
const health = () =>
  screen
    .getByText("Kesehatan Penjualan & Keuangan", {
      selector: '[data-slot="card-title"]',
    })
    .closest('[data-slot="card"]') as HTMLElement;
const activity = () =>
  screen
    .getByText("Aktivitas Terbaru", {
      selector: '[data-slot="card-title"]',
    })
    .closest('[data-slot="card"]') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  wire.getSession.mockResolvedValue(USER);
  wire.resolveSessionIds.mockResolvedValue({ userId: SELF, orgId: ORG });
  wire.getOrg.mockResolvedValue({ id: ORG, name: "PT Maju" });
  wire.getEmployeeStats.mockResolvedValue({ total: 0, active: 0, inactive: 0 });
  wire.countPresentToday.mockResolvedValue(0);
  wire.countPendingLeaves.mockResolvedValue(0);
  wire.countActiveProjects.mockResolvedValue(0);
  wire.countProjects.mockResolvedValue(0);
  wire.listProjects.mockResolvedValue([]);
  wire.getDealStats.mockResolvedValue(dealStats());
  wire.listDeals.mockResolvedValue([]);
  wire.getInvoiceStats.mockResolvedValue({
    count: 0,
    billed: 0,
    paid: 0,
    outstanding: 0,
    unpaidCount: 0,
  });
  wire.listInvoices.mockResolvedValue([]);
  wire.listAnnouncements.mockResolvedValue([]);
  wire.financialReports.mockResolvedValue({
    income: { revenue: [], expense: [], netIncome: 0 },
    balance: {},
  });
});

describe("dashboard summary", () => {
  it("a month without revenue shows Rp0, not the total of older invoices", async () => {
    // January to November invoices are settled; this month has no sales yet.
    wire.listInvoices.mockResolvedValue([
      invoice("i1", "paid", 480_000_000),
      invoice("i2", "paid"),
    ]);

    render(await DashboardPage());

    expect(
      within(card("Penjualan Bulan Ini")).getByText("Rp0"),
    ).toBeInTheDocument();
  });

  it("the month is the Jakarta month, also when UTC is still in the previous month", async () => {
    // 2026-11-30T17:00:00Z = 1 Desember 2026 pukul 00.00 WIB; UTC masih 30
    // November. Halaman yang memakai bulan UTC meminta "2026-11".
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T17:00:00Z"));
    try {
      render(await DashboardPage());

      expect(wire.financialReports).toHaveBeenCalledWith(ORG, "2026-12");
    } finally {
      vi.useRealTimers();
    }
  });

  it("Laba Bersih Berjalan is this month's result, not the all-time total", async () => {
    // Since founding the profit is Rp200 million; this month is a Rp5 million
    // loss. financialReports without period returns the cumulative figure;
    // with period, that month only.
    const month = jakartaDateISO(new Date()).slice(0, 7);
    const income = (netIncome: number) => ({
      income: {
        revenue: [],
        expense: [{ balance: Math.abs(netIncome) }],
        netIncome,
      },
      balance: {},
    });
    wire.financialReports.mockImplementation(
      (_orgId: string, period?: string) =>
        Promise.resolve(income(period ? -5_000_000 : 200_000_000)),
    );

    render(await DashboardPage());

    expect(
      within(box("Laba Bersih Berjalan")).getByText("-Rp5.000.000"),
    ).toBeInTheDocument();
    // Only the current month's report is read, once.
    expect(wire.financialReports).toHaveBeenCalledTimes(1);
    expect(wire.financialReports).toHaveBeenCalledWith(ORG, month);
  });

  it("faktur belum lunas counts every sent invoice and no draft", async () => {
    // Hanya dua draf yang masuk daftar 100 faktur terbaru.
    wire.listInvoices.mockResolvedValue([
      invoice("i1", "draft", 5_000_000),
      invoice("i2", "draft", 5_000_000),
    ]);
    wire.getInvoiceStats.mockResolvedValue({
      count: 140,
      billed: 0,
      paid: 0,
      outstanding: 0,
      unpaidCount: 42,
    });

    render(await DashboardPage());

    expect(
      within(card("Penjualan Bulan Ini")).getByText("42 faktur belum lunas"),
    ).toBeInTheDocument();
    expect(within(box("Faktur Belum Lunas")).getByText("42")).toBeVisible();
  });

  it("a total above the safe integer limit shows — instead of failing the page", async () => {
    // Each deal is valid; the SQL SUM exceeds Number.MAX_SAFE_INTEGER.
    wire.getDealStats.mockResolvedValue(
      dealStats({ count: 2, value: 10_000_000_000_000_000 }),
    );

    render(await DashboardPage());

    expect(
      within(box("Nilai Pipeline Aktif")).getByText("—"),
    ).toBeInTheDocument();
    expect(screen.getByText("Total —")).toBeInTheDocument();
  });

  it("reads every KPI from the uncapped aggregates, never from a list", async () => {
    // 743 employees, 640 deals, 900 invoices: a list capped at 500/100 rows
    // would count too few.
    wire.getEmployeeStats.mockResolvedValue({
      total: 743,
      active: 700,
      inactive: 43,
    });
    wire.countPresentToday.mockResolvedValue(321);
    wire.countPendingLeaves.mockResolvedValue(12);
    wire.getDealStats.mockResolvedValue({
      open: { count: 640, value: 900_000_000 },
      won: { count: 80, value: 100_000_000 },
      lost: { count: 5, value: 20_000_000 },
    });
    wire.getInvoiceStats.mockResolvedValue({
      count: 900,
      billed: 0,
      paid: 0,
      outstanding: 0,
      unpaidCount: 42,
    });

    render(await DashboardPage());

    expect(within(card("Karyawan Hadir")).getByText("321")).toBeInTheDocument();
    expect(
      within(card("Karyawan Hadir")).getByText("dari 743 karyawan"),
    ).toBeInTheDocument();
    expect(within(card("Cuti Menunggu")).getByText("12")).toBeInTheDocument();
    expect(
      within(box("Nilai Pipeline Aktif")).getByText("Rp900.000.000"),
    ).toBeInTheDocument();
    expect(within(box("Faktur Belum Lunas")).getByText("42")).toBeVisible();
    expect(
      within(health()).getByText("Distribusi Nilai Deal (725 deal)"),
    ).toBeInTheDocument();

    const today = jakartaDateISO(new Date());
    expect(wire.getEmployeeStats).toHaveBeenCalledWith(ORG);
    expect(wire.countPresentToday).toHaveBeenCalledWith(ORG, today);
    // Role and leave scope are the same as the org-wide leave list.
    expect(wire.countPendingLeaves).toHaveBeenCalledWith(SELF, ORG);
    expect(wire.getDealStats).toHaveBeenCalledWith(ORG);
    expect(wire.getInvoiceStats).toHaveBeenCalledWith(ORG);
  });

  it("Proyek Aktif counts projects whose status is active, not planning", async () => {
    wire.countActiveProjects.mockResolvedValue(4);
    wire.countProjects.mockResolvedValue(9);

    render(await DashboardPage());

    const proyek = card("Proyek Aktif");
    expect(within(proyek).getByText("4")).toBeInTheDocument();
    expect(within(proyek).getByText("dari 9 proyek")).toBeInTheDocument();
    expect(wire.countActiveProjects).toHaveBeenCalledWith(ORG);
  });

  it("reads the project total from countProjects without loading the project list", async () => {
    wire.countProjects.mockResolvedValue(9);

    render(await DashboardPage());

    expect(
      within(card("Proyek Aktif")).getByText("dari 9 proyek"),
    ).toBeInTheDocument();
    expect(wire.countProjects).toHaveBeenCalledWith(ORG);
    expect(wire.listProjects).not.toHaveBeenCalled();
  });

  it("a failed query shows — instead of a figure that looks valid", async () => {
    const down = new Error("db down");
    wire.getEmployeeStats.mockRejectedValue(down);
    wire.countPresentToday.mockRejectedValue(down);
    wire.countPendingLeaves.mockRejectedValue(down);
    wire.countActiveProjects.mockRejectedValue(down);
    wire.countProjects.mockRejectedValue(down);
    wire.getDealStats.mockRejectedValue(down);
    wire.getInvoiceStats.mockRejectedValue(down);

    render(await DashboardPage());

    const hadir = card("Karyawan Hadir");
    expect(within(hadir).getByText("—")).toBeInTheDocument();
    expect(within(hadir).getByText("dari — karyawan")).toBeInTheDocument();
    const cuti = card("Cuti Menunggu");
    expect(within(cuti).getByText("—")).toBeInTheDocument();
    expect(
      within(cuti).getByText("Data cuti tidak tersedia"),
    ).toBeInTheDocument();
    expect(within(cuti).queryByText("Semua tertangani")).toBeNull();
    const proyek = card("Proyek Aktif");
    expect(within(proyek).getByText("—")).toBeInTheDocument();
    expect(within(proyek).getByText("dari — proyek")).toBeInTheDocument();
    expect(
      within(box("Nilai Pipeline Aktif")).getByText("—"),
    ).toBeInTheDocument();
    expect(within(box("Faktur Belum Lunas")).getByText("—")).toBeVisible();
    expect(
      within(health()).getByText("Distribusi pipeline tidak tersedia."),
    ).toBeInTheDocument();
    expect(within(health()).queryByText(/Total Rp/)).toBeNull();
  });

  it("orders recent activity by time across announcements, deals and invoices", async () => {
    wire.listAnnouncements.mockResolvedValue([
      announcement("a1", hoursAgo(1)),
      announcement("a2", hoursAgo(50)), // oldest: cut from the 6 items
    ]);
    wire.listDeals.mockResolvedValue([
      deal("d1", 40_000_000, hoursAgo(3)),
      deal("d2", 10_000_000, hoursAgo(30)),
      deal("d3", 5_000_000, hoursAgo(0.5)), // newest
    ]);
    wire.listInvoices.mockResolvedValue([
      invoice("i1", "paid", 1_500_000, hoursAgo(2)),
      invoice("i2", "cancelled", 2_000_000, hoursAgo(10)),
    ]);

    render(await DashboardPage());

    const links = within(activity())
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(links).toEqual([
      "/laporan",
      "/crm/d3",
      "/pengumuman",
      "/faktur/i1",
      "/crm/d1",
      "/faktur/i2",
      "/crm/d2",
    ]);
    expect(within(activity()).getByText("Pengumuman a1")).toBeInTheDocument();
    expect(
      within(activity()).queryByText("Pengumuman a2"),
    ).not.toBeInTheDocument();

    // The feed takes a few newest items per source, not the whole history.
    expect(wire.listDeals).toHaveBeenCalledWith(ORG, undefined, 6);
    expect(wire.listInvoices).toHaveBeenCalledWith(ORG, 6);
    expect(wire.listAnnouncements).toHaveBeenCalledWith(ORG, { limit: 6 });
  });

  it("labels a cancelled invoice Batal, not Draf", async () => {
    wire.listInvoices.mockResolvedValue([invoice("i1", "cancelled")]);

    render(await DashboardPage());

    const badge = within(activity())
      .getByRole("link", { name: /Faktur INV-i1/ })
      .querySelector('[data-slot="badge"]');
    expect(badge).toHaveTextContent("Batal");
    expect(badge).toHaveAttribute("data-variant", "neutral");
  });
});
