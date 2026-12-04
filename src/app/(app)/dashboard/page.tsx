import { jakartaDateISO } from "@/lib/date";
import { getOptionalWorkspaceSession } from "@/lib/workspace-session";
import { incomeStatement } from "@/lib/accounting/service";
import { listAnnouncements } from "@/lib/announcements/service";
import { countPresentToday } from "@/lib/attendance/service";
import { getDealStats, listDeals } from "@/lib/deals/service";
import { invoiceStatusMeta } from "@/lib/invoicing/labels";
import { getInvoiceStats, listInvoices } from "@/lib/invoicing/service";
import { countPendingLeaves } from "@/lib/leave/service";
import { formatIDR, formatIDRTotal } from "@/lib/money";
import { getEmployeeStats } from "@/lib/repos/hrm-repo";
import { getOrg } from "@/lib/repos/org-repo";
import { countActiveProjects, countProjects } from "@/lib/repos/project-repo";
import {
  DashboardView,
  type DashboardActivityItem,
  type DashboardSummary,
} from "./dashboard-view";

export const metadata = { title: "Dashboard" };

/** Activity feed items fetched per source, and the total that is displayed. */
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

/** A failed query result becomes null, not zero: null is displayed as "—". */
function valueOf<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

/** Activity feed items with their timestamp, for ordering across sources. */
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
  const ws = await getOptionalWorkspaceSession();
  if (!ws) return null;
  const { userId, orgId } = ws;

  const today = jakartaDateISO(new Date());
  const month = today.slice(0, 7);

  const [
    orgRes,
    empStatsRes,
    presentRes,
    leavesRes,
    activeProjectsRes,
    totalProjectsRes,
    dealStatsRes,
    dealsRes,
    invoiceStatsRes,
    invoicesRes,
    announcementsRes,
    incomeRes,
  ] = await Promise.allSettled([
    // KPIs always come from the aggregate query without a cap; the list
    // only fills the feed.
    getOrg(orgId),
    getEmployeeStats(orgId),
    countPresentToday(orgId, today),
    countPendingLeaves(userId, orgId),
    countActiveProjects(orgId),
    countProjects(orgId),
    getDealStats(orgId),
    listDeals(orgId, undefined, FEED_SIZE),
    getInvoiceStats(orgId),
    listInvoices(orgId, FEED_SIZE),
    listAnnouncements(orgId, { limit: FEED_SIZE }),
    incomeStatement(orgId, month),
  ]);

  const org = valueOf(orgRes);
  const employeeStats = valueOf(empStatsRes);
  const presentToday = valueOf(presentRes);
  const pendingLeaves = valueOf(leavesRes);
  const activeProjects = valueOf(activeProjectsRes);
  const totalProjects = valueOf(totalProjectsRes);
  const dealStats = valueOf(dealStatsRes);
  const deals = valueOf(dealsRes);
  const invoiceStats = valueOf(invoiceStatsRes);
  const invoices = valueOf(invoicesRes);
  const announcements = valueOf(announcementsRes);
  const income = valueOf(incomeRes);

  // Angka bulan berjalan dari laporan bulan itu. Nol adalah nilai sah (belum
  // ada penjualan); "—" hanya saat query laporan gagal.
  const revenueMtd = income
    ? income.revenue.reduce((sum, r) => sum + r.balance, 0)
    : null;
  const netProfit = income ? income.netIncome : null;

  // null = the deal aggregate query failed: the pipeline section appears
  // unavailable.
  const pipelineSlices = dealStats
    ? PIPELINE_SLICES.flatMap(({ status, label, colorClass }) => {
        const { count, value } = dealStats[status];
        return count > 0 ? [{ label, count, value, colorClass }] : [];
      })
    : null;

  // The feed is sorted by each item's timestamp, not per source.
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
    totalProjects,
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
