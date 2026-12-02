import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { financialReports } from "@/lib/accounting/service";
import { getInvoiceStats, listInvoices } from "@/lib/invoicing/service";
import { listLeaveRequests } from "@/lib/leave/repo";
import { formatIDR, formatIDRTotal } from "@/lib/money";
import {
  listDeals,
  sumDealsByStatus,
  type DealStatusTotal,
} from "@/lib/repos/crm-repo";
import { listAttendances, listEmployees } from "@/lib/repos/hrm-repo";
import { getOrg } from "@/lib/repos/org-repo";
import { listProjects } from "@/lib/repos/project-repo";
import { listAnnouncements } from "@/lib/review/service";
import {
  DashboardView,
  type DashboardActivityItem,
  type DashboardSummary,
} from "./dashboard-view";

export const metadata = { title: "Dashboard" };

async function loadDashboardSummary(): Promise<DashboardSummary | null> {
  let user = null;
  try {
    user = await session.getSession();
  } catch {
    return null;
  }
  if (!user) return null;

  let ids = null;
  try {
    ids = await resolveSessionIds(user);
  } catch {
    return null;
  }
  if (!ids) return null;

  const today = jakartaDateISO(new Date());
  const month = today.slice(0, 7);

  const [
    orgRes,
    empRes,
    attRes,
    leaveRes,
    projRes,
    dealsRes,
    dealTotalsRes,
    invRes,
    statsRes,
    annRes,
    repRes,
  ] = await Promise.allSettled([
    getOrg(ids.orgId),
    listEmployees(ids.orgId),
    listAttendances(ids.orgId, { from: today, to: today }),
    listLeaveRequests(ids.userId, ids.orgId),
    listProjects(ids.orgId),
    // Daftar 500 deal terbaru hanya untuk feed aktivitas; angka pipeline dari
    // agregat per status.
    listDeals(ids.orgId),
    sumDealsByStatus(ids.orgId),
    // Daftar 100 terbaru hanya untuk feed aktivitas; angka KPI dari agregat.
    listInvoices(ids.orgId),
    getInvoiceStats(ids.orgId),
    listAnnouncements(ids.orgId),
    financialReports(ids.orgId, month),
  ]);

  const org = orgRes.status === "fulfilled" ? orgRes.value : null;
  const employees = empRes.status === "fulfilled" ? empRes.value : [];
  const attendances = attRes.status === "fulfilled" ? attRes.value : [];
  const leaves = leaveRes.status === "fulfilled" ? leaveRes.value : [];
  const projects = projRes.status === "fulfilled" ? projRes.value : [];
  const deals = dealsRes.status === "fulfilled" ? dealsRes.value : [];
  const dealTotals: Record<string, DealStatusTotal> =
    dealTotalsRes.status === "fulfilled" ? dealTotalsRes.value : {};
  const invoices = invRes.status === "fulfilled" ? invRes.value : [];
  const invoiceStats = statsRes.status === "fulfilled" ? statsRes.value : null;
  const announcements = annRes.status === "fulfilled" ? annRes.value : [];
  const reports = repRes.status === "fulfilled" ? repRes.value : null;

  const presentToday = attendances.filter((a) =>
    ["ontime", "late", "wfh"].includes(a.status),
  ).length;
  const pendingLeaves = leaves.filter((l) => l.status === "pending").length;
  const activeProjects = projects.filter(
    (p) => p.status === "active" || p.status === "planning",
  ).length;

  // Angka bulan berjalan dari laporan bulan itu. Nol adalah nilai sah (belum
  // ada penjualan); "—" hanya saat query laporan gagal.
  const revenueMtd = reports
    ? reports.income.revenue.reduce((sum, r) => sum + r.balance, 0)
    : null;

  const byStatus = (status: string): DealStatusTotal =>
    dealTotals[status] ?? { count: 0, value: 0 };
  const openDeals = byStatus("open");

  const netProfit = reports ? reports.income.netIncome : null;

  // Draf belum dikirim, jadi belum menjadi piutang.
  const unpaidInvoicesCount = invoiceStats ? invoiceStats.unpaidCount : 0;

  const pipelineSlices = [
    {
      label: "Terbuka",
      ...openDeals,
      colorClass: "bg-chart-1",
    },
    {
      label: "Menang",
      ...byStatus("won"),
      colorClass: "bg-chart-2",
    },
    {
      label: "Kalah",
      ...byStatus("lost"),
      colorClass: "bg-status-error-dot",
    },
  ].filter((s) => s.count > 0);

  const activities: DashboardActivityItem[] = [];

  for (const a of announcements.slice(0, 2)) {
    activities.push({
      id: `ann-${a.id}`,
      title: a.title,
      subtitle: a.body,
      href: "/pengumuman",
      kind: "announcement",
      badge: { label: "Pengumuman", variant: "neutral" },
    });
  }

  for (const d of deals.slice(0, 2)) {
    activities.push({
      id: `deal-${d.id}`,
      title: d.title,
      subtitle: "Peluang penjualan CRM",
      meta: formatIDR(d.value),
      href: `/crm/${d.id}`,
      kind: "deal",
      badge:
        d.status === "won"
          ? { label: "Menang", variant: "success" }
          : d.status === "lost"
            ? { label: "Kalah", variant: "destructive" }
            : { label: "Terbuka", variant: "info" },
    });
  }

  for (const inv of invoices.slice(0, 2)) {
    activities.push({
      id: `inv-${inv.id}`,
      title: `Faktur ${inv.invoiceNumber}`,
      subtitle: `Jatuh tempo ${inv.dueDate}`,
      meta: formatIDR(inv.total),
      href: `/faktur/${inv.id}`,
      kind: "invoice",
      badge:
        inv.status === "paid"
          ? { label: "Lunas", variant: "success" }
          : inv.status === "overdue"
            ? { label: "Jatuh Tempo", variant: "destructive" }
            : inv.status === "sent"
              ? { label: "Terkirim", variant: "info" }
              : { label: "Draf", variant: "neutral" },
    });
  }

  return {
    orgName: org?.name ?? null,
    presentToday,
    totalEmployees: employees.length,
    pendingLeaves,
    activeProjects,
    totalProjects: projects.length,
    salesMtdFormatted: revenueMtd === null ? "—" : formatIDRTotal(revenueMtd),
    openDealsCount: openDeals.count,
    openDealsValueFormatted: formatIDRTotal(openDeals.value),
    netProfitFormatted: netProfit === null ? "—" : formatIDRTotal(netProfit),
    unpaidInvoicesCount,
    pipelineSlices,
    activities: activities.slice(0, 6),
  };
}

export const instant = false;

export default async function DashboardPage() {
  const summary = await loadDashboardSummary();
  return <DashboardView summary={summary} />;
}
