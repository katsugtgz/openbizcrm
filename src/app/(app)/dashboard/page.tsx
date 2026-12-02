import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { financialReports } from "@/lib/accounting/service";
import { invoiceStatusMeta } from "@/lib/invoicing/labels";
import { getInvoiceStats, listInvoices } from "@/lib/invoicing/service";
import { countPendingLeaves } from "@/lib/leave/repo";
import { formatIDR, formatIDRTotal } from "@/lib/money";
import { getDealStats, listDeals } from "@/lib/repos/crm-repo";
import { countPresentToday, getEmployeeStats } from "@/lib/repos/hrm-repo";
import { getOrg } from "@/lib/repos/org-repo";
import { countActiveProjects, listProjects } from "@/lib/repos/project-repo";
import { listAnnouncements } from "@/lib/review/service";
import {
  DashboardView,
  type DashboardActivityItem,
  type DashboardSummary,
} from "./dashboard-view";

export const metadata = { title: "Dashboard" };

/** Item feed aktivitas yang diambil per sumber, dan total yang ditampilkan. */
const FEED_SIZE = 6;

const PIPELINE_SLICES: {
  status: "open" | "won" | "lost";
  label: string;
  colorClass: string;
}[] = [
  { status: "open", label: "Terbuka", colorClass: "bg-chart-1" },
  { status: "won", label: "Menang", colorClass: "bg-chart-2" },
  { status: "lost", label: "Kalah", colorClass: "bg-status-error-dot" },
];

/** Hasil query yang gagal menjadi null, bukan nol: null ditampilkan "—". */
function valueOf<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

/** Item feed aktivitas beserta stempel waktunya, untuk urut lintas sumber. */
function feedEntries<T extends { createdAt: Date }>(
  rows: T[] | null,
  toActivity: (row: T) => DashboardActivityItem,
) {
  return (rows ?? []).map((row) => ({
    at: row.createdAt.getTime(),
    item: toActivity(row),
  }));
}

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
    empStatsRes,
    presentRes,
    leavesRes,
    activeProjectsRes,
    projectsRes,
    dealStatsRes,
    dealsRes,
    invoiceStatsRes,
    invoicesRes,
    announcementsRes,
    reportsRes,
  ] = await Promise.allSettled([
    // KPI selalu dari query agregat tanpa cap; daftar hanya mengisi feed.
    getOrg(ids.orgId),
    getEmployeeStats(ids.orgId),
    countPresentToday(ids.orgId, today),
    countPendingLeaves(ids.userId, ids.orgId),
    countActiveProjects(ids.orgId),
    listProjects(ids.orgId),
    getDealStats(ids.orgId),
    listDeals(ids.orgId, undefined, FEED_SIZE),
    getInvoiceStats(ids.orgId),
    listInvoices(ids.orgId, FEED_SIZE),
    listAnnouncements(ids.orgId, { limit: FEED_SIZE }),
    financialReports(ids.orgId, month),
  ]);

  const org = valueOf(orgRes);
  const employeeStats = valueOf(empStatsRes);
  const presentToday = valueOf(presentRes);
  const pendingLeaves = valueOf(leavesRes);
  const activeProjects = valueOf(activeProjectsRes);
  const projects = valueOf(projectsRes);
  const dealStats = valueOf(dealStatsRes);
  const deals = valueOf(dealsRes);
  const invoiceStats = valueOf(invoiceStatsRes);
  const invoices = valueOf(invoicesRes);
  const announcements = valueOf(announcementsRes);
  const reports = valueOf(reportsRes);

  // Angka bulan berjalan dari laporan bulan itu. Nol adalah nilai sah (belum
  // ada penjualan); "—" hanya saat query laporan gagal.
  const revenueMtd = reports
    ? reports.income.revenue.reduce((sum, r) => sum + r.balance, 0)
    : null;
  const netProfit = reports ? reports.income.netIncome : null;

  // null = query agregat deal gagal: bagian pipeline tampil tidak tersedia.
  const pipelineSlices = dealStats
    ? PIPELINE_SLICES.flatMap(({ status, label, colorClass }) => {
        const { count, value } = dealStats[status];
        return count > 0 ? [{ label, count, value, colorClass }] : [];
      })
    : null;

  // Feed diurutkan dari stempel waktu tiap item, bukan per sumber.
  const activities = [
    ...feedEntries(announcements, (a) => ({
      id: `ann-${a.id}`,
      title: a.title,
      subtitle: a.body,
      href: "/pengumuman",
      kind: "announcement",
      badge: { label: "Pengumuman", variant: "neutral" },
    })),
    ...feedEntries(deals, (d) => ({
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
    })),
    ...feedEntries(invoices, (inv) => ({
      id: `inv-${inv.id}`,
      title: `Faktur ${inv.invoiceNumber}`,
      subtitle: `Jatuh tempo ${inv.dueDate}`,
      meta: formatIDR(inv.total),
      href: `/faktur/${inv.id}`,
      kind: "invoice",
      badge: invoiceStatusMeta(inv.status),
    })),
  ]
    .sort((a, b) => b.at - a.at)
    .map((entry) => entry.item)
    .slice(0, FEED_SIZE);

  return {
    orgName: org?.name ?? null,
    presentToday,
    totalEmployees: employeeStats ? employeeStats.total : null,
    pendingLeaves,
    activeProjects,
    totalProjects: projects ? projects.length : null,
    salesMtdFormatted: revenueMtd === null ? "—" : formatIDRTotal(revenueMtd),
    openDealsCount: dealStats ? dealStats.open.count : null,
    openDealsValueFormatted: dealStats
      ? formatIDRTotal(dealStats.open.value)
      : "—",
    netProfitFormatted: netProfit === null ? "—" : formatIDRTotal(netProfit),
    unpaidInvoicesCount: invoiceStats ? invoiceStats.unpaidCount : null,
    pipelineSlices,
    activities,
  };
}

export const instant = false;

export default async function DashboardPage() {
  const summary = await loadDashboardSummary();
  return <DashboardView summary={summary} />;
}
