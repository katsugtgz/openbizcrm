import { describe, it, expect, vi, beforeEach } from "vitest";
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
  listInvoices: vi.fn(),
  getInvoiceStats: vi.fn(),
  listAnnouncements: vi.fn(),
  financialReports: vi.fn(),
  trialBalanceService: vi.fn(),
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
  trialBalanceService: wire.trialBalanceService,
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
  wire.listInvoices.mockResolvedValue([]);
  wire.listAnnouncements.mockResolvedValue([]);
  wire.getInvoiceStats.mockResolvedValue({
    count: 0,
    billed: 0,
    paid: 0,
    outstanding: 0,
    unpaidCount: 0,
  });
  wire.financialReports.mockResolvedValue({
    income: { revenue: [], expense: [], netIncome: 0 },
    balance: {},
  });
  wire.trialBalanceService.mockResolvedValue({ lines: [] });
});

describe("dashboard summary", () => {
  it("a month without revenue shows Rp0, not the total of older invoices", async () => {
    // Faktur Januari–November sudah dilunasi; bulan ini belum ada penjualan.
    wire.listInvoices.mockResolvedValue([
      invoice("i1", "paid", 480_000_000),
      invoice("i2", "paid"),
    ]);

    render(await DashboardPage());

    expect(
      within(card("Penjualan Bulan Ini")).getByText("Rp0"),
    ).toBeInTheDocument();
  });

  it("Laba Bersih Berjalan is this month's result, not the all-time total", async () => {
    // Sejak berdiri laba Rp200 juta; bulan ini rugi Rp5 juta.
    wire.trialBalanceService.mockResolvedValue({
      lines: [{ type: "revenue", balance: 200_000_000 }],
    });
    wire.financialReports.mockResolvedValue({
      income: {
        revenue: [],
        expense: [{ balance: 5_000_000 }],
        netIncome: -5_000_000,
      },
      balance: {},
    });

    render(await DashboardPage());

    expect(
      within(box("Laba Bersih Berjalan")).getByText("-Rp5.000.000"),
    ).toBeInTheDocument();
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
    // Dua deal valid; jumlahnya melewati Number.MAX_SAFE_INTEGER.
    wire.listDeals.mockResolvedValue([
      deal("d1", 5_000_000_000_000_000),
      deal("d2", 5_000_000_000_000_000),
    ]);

    render(await DashboardPage());

    expect(
      within(box("Nilai Pipeline Aktif")).getByText("—"),
    ).toBeInTheDocument();
    expect(screen.getByText("Total —")).toBeInTheDocument();
  });
});
