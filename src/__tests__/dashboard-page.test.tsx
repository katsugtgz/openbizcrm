import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

/**
 * Angka ringkasan dashboard: apa yang dibaca pengguna di kartu KPI. Bacaan
 * server menyentuh database, jadi diganti spy.
 */
const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  getOrg: vi.fn(),
  listEmployees: vi.fn(),
  listAttendances: vi.fn(),
  listLeaveRequests: vi.fn(),
  listProjects: vi.fn(),
  listDeals: vi.fn(),
  sumDealsByStatus: vi.fn(),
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
  listEmployees: wire.listEmployees,
  listAttendances: wire.listAttendances,
}));
vi.mock("@/lib/leave/repo", () => ({
  listLeaveRequests: wire.listLeaveRequests,
}));
vi.mock("@/lib/repos/project-repo", () => ({
  listProjects: wire.listProjects,
}));
vi.mock("@/lib/repos/crm-repo", () => ({
  listDeals: wire.listDeals,
  sumDealsByStatus: wire.sumDealsByStatus,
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

// 2026-11-28T17:00:00Z = 29 November 2026 pukul 00:00 WIB: bulan berjalan
// 2026-11, sementara UTC masih 28 November.
const NOW = new Date("2026-11-28T17:00:00Z");
const THIS_MONTH = "2026-11";
/** Laporan bulan November saja: belum ada penjualan, rugi Rp5 juta. */
const MONTH_REPORT = {
  income: {
    revenue: [],
    expense: [{ balance: 5_000_000 }],
    netIncome: -5_000_000,
  },
  balance: {},
};
/** Laporan kumulatif: penjualan Rp480 juta, laba Rp200 juta. */
const ALL_TIME_REPORT = {
  income: {
    revenue: [{ balance: 480_000_000 }],
    expense: [],
    netIncome: 200_000_000,
  },
  balance: {},
};

/** Laporan dijawab menurut periode yang diminta, seperti layanan aslinya. */
function reportsByPeriod() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  wire.financialReports.mockImplementation(
    async (_orgId: string, period?: string) =>
      period === THIS_MONTH ? MONTH_REPORT : ALL_TIME_REPORT,
  );
}

const invoice = (id: string, status: string, total = 1000) => ({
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
});
const deal = (id: string, value: number) => ({
  id,
  orgId: ORG,
  pipelineId: "p1",
  stageId: "s1",
  companyId: "c1",
  title: `Deal ${id}`,
  value,
  status: "open",
});
/** Kartu KPI: elemen terdalam yang memuat label, angka, dan sublabelnya. */
const card = (label: string) =>
  screen.getByText(label).closest(".group") as HTMLElement;
/** Kotak angka kecil di kartu Kesehatan Penjualan (label + satu angka). */
const box = (label: string) =>
  screen.getByText(label).parentElement as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  wire.getSession.mockResolvedValue(USER);
  wire.resolveSessionIds.mockResolvedValue({ userId: SELF, orgId: ORG });
  wire.getOrg.mockResolvedValue({ id: ORG, name: "PT Maju" });
  wire.listEmployees.mockResolvedValue([]);
  wire.listAttendances.mockResolvedValue([]);
  wire.listLeaveRequests.mockResolvedValue([]);
  wire.listProjects.mockResolvedValue([]);
  wire.listDeals.mockResolvedValue([]);
  wire.sumDealsByStatus.mockResolvedValue({});
  wire.listInvoices.mockResolvedValue([]);
  wire.listAnnouncements.mockResolvedValue([]);
  wire.getInvoiceStats.mockResolvedValue({
    count: 0,
    billed: 0,
    paid: 0,
    outstanding: 0,
    unpaidCount: 0,
  });
  wire.financialReports.mockResolvedValue(MONTH_REPORT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("dashboard summary", () => {
  it("a month without revenue shows Rp0, not the total of older invoices", async () => {
    reportsByPeriod();

    render(await DashboardPage());

    expect(
      within(card("Penjualan Bulan Ini")).getByText("Rp0"),
    ).toBeInTheDocument();
    // Angka bulan ini harus berasal dari laporan bulan ini.
    expect(wire.financialReports).toHaveBeenCalledWith(ORG, THIS_MONTH);
  });

  it("Laba Bersih Berjalan is this month's result, not the all-time total", async () => {
    reportsByPeriod();

    render(await DashboardPage());

    expect(
      within(box("Laba Bersih Berjalan")).getByText("-Rp5.000.000"),
    ).toBeInTheDocument();
    expect(wire.financialReports).toHaveBeenCalledWith(ORG, THIS_MONTH);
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

  it("pipeline value and deal counts cover every deal, not only the 500 newest on the list", async () => {
    // Daftar deal terpotong di 500 baris terbaru; agregat menghitung semuanya.
    wire.listDeals.mockResolvedValue([]);
    wire.sumDealsByStatus.mockResolvedValue({
      open: { count: 600, value: 500_000_000 },
      won: { count: 10, value: 60_000_000 },
    });

    render(await DashboardPage());

    expect(
      within(box("Nilai Pipeline Aktif")).getByText("Rp500.000.000"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Distribusi Nilai Deal (610 deal)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Total Rp560.000.000")).toBeInTheDocument();
    expect(screen.getByText(/\(600 deal · \d+% nilai\)/)).toBeInTheDocument();
  });

  it("a total above the safe integer limit shows — instead of failing the page", async () => {
    // Tiap deal masih valid; jumlahnya melewati Number.MAX_SAFE_INTEGER.
    wire.listDeals.mockResolvedValue([
      deal("d1", 5_000_000_000_000_000),
      deal("d2", 5_000_000_000_000_000),
    ]);
    wire.sumDealsByStatus.mockResolvedValue({
      open: { count: 2, value: 10_000_000_000_000_000 },
    });

    render(await DashboardPage());

    expect(
      within(box("Nilai Pipeline Aktif")).getByText("—"),
    ).toBeInTheDocument();
    expect(screen.getByText("Total —")).toBeInTheDocument();
  });
});
