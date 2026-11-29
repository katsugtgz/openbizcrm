import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { trialBalanceService, financialReports } from "@/lib/accounting/service";
import { listInvoices } from "@/lib/invoicing/service";
import { listLeaveRequests } from "@/lib/leave/repo";
import { formatIDR } from "@/lib/money";
import { listDeals } from "@/lib/repos/crm-repo";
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
    invRes,
    annRes,
    repRes,
    tbRes,
  ] = await Promise.allSettled([
    getOrg(ids.orgId),
    listEmployees(ids.orgId),
    listAttendances(ids.orgId, { from: today, to: today }),
    listLeaveRequests(ids.userId, ids.orgId),
    listProjects(ids.orgId),
    listDeals(ids.orgId),
    listInvoices(ids.orgId),
    listAnnouncements(ids.orgId),
    financialReports(ids.orgId, month),
    trialBalanceService(ids.orgId),
  ]);

  const org = orgRes.status === "fulfilled" ? orgRes.value : null;
  const employees = empRes.status === "fulfilled" ? empRes.value : [];
  const attendances = attRes.status === "fulfilled" ? attRes.value : [];
  const leaves = leaveRes.status === "fulfilled" ? leaveRes.value : [];
  const projects = projRes.status === "fulfilled" ? projRes.value : [];
  const deals = dealsRes.status === "fulfilled" ? dealsRes.value : [];
  const invoices = invRes.status === "fulfilled" ? invRes.value : [];
  const announcements = annRes.status === "fulfilled" ? annRes.value : [];
  const reports = repRes.status === "fulfilled" ? repRes.value : null;
  const tb = tbRes.status === "fulfilled" ? tbRes.value : null;

  const presentToday = attendances.filter((a) =>
    ["ontime", "late", "wfh"].includes(a.status),
  ).length;
  const pendingLeaves = leaves.filter((l) => l.status === "pending").length;
  const activeProjects = projects.filter(
    (p) => p.status === "active" || p.status === "planning",
  ).length;

  const revenueMtd = reports
    ? reports.income.revenue.reduce((sum, r) => sum + r.balance, 0)
    : null;
  const invoiceSalesTotal = invoices
    .filter((i) => i.status === "paid" || i.status === "sent")
    .reduce((sum, i) => sum + i.total, 0);
  const salesValue =
    revenueMtd !== null && revenueMtd > 0 ? revenueMtd : invoiceSalesTotal;

  const openDeals = deals.filter((d) => d.status === "open");
  const wonDeals = deals.filter((d) => d.status === "won");
  const lostDeals = deals.filter((d) => d.status === "lost");
  const openDealsValue = openDeals.reduce((sum, d) => sum + d.value, 0);

  const pickTb = (type: string) =>
    tb
      ? tb.lines
          .filter((l) => l.type === type)
          .reduce((sum, l) => sum + l.balance, 0)
      : 0;
  const netProfit = tb ? pickTb("revenue") - pickTb("expense") : 0;

  const unpaidInvoicesCount = invoices.filter(
    (i) => i.status === "sent" || i.status === "overdue" || i.status === "draft",
  ).length;

  const pipelineSlices = [
    {
      label: "Terbuka",
      count: openDeals.length,
      value: openDealsValue,
      colorClass: "bg-chart-1",
    },
    {
      label: "Menang",
      count: wonDeals.length,
      value: wonDeals.reduce((s, d) => s + d.value, 0),
      colorClass: "bg-chart-2",
    },
    {
      label: "Kalah",
      count: lostDeals.length,
      value: lostDeals.reduce((s, d) => s + d.value, 0),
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
    salesMtdFormatted: formatIDR(salesValue),
    openDealsCount: openDeals.length,
    openDealsValueFormatted: formatIDR(openDealsValue),
    netProfitFormatted: formatIDR(netProfit),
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
