import Link from "next/link";
import { formatIDRTotal } from "@/lib/money";
import {
  Activity,
  ArrowRight,
  CalendarClock,
  ChevronRight,
  Fingerprint,
  Handshake,
  Kanban,
  Landmark,
  Megaphone,
  Receipt,
  ShoppingCart,
  TrendingUp,
  Users,
} from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export interface DashboardActivityItem {
  id: string;
  title: string;
  subtitle: string;
  meta?: string;
  href: string;
  kind: "announcement" | "deal" | "invoice" | "project";
  badge?: {
    label: string;
    variant: "success" | "warning" | "destructive" | "info" | "neutral";
  };
}

export interface PipelineSlice {
  label: string;
  count: number;
  value: number;
  colorClass: string;
}

export interface DashboardSummary {
  /**
   * null = the source query failed. Shows "—", not a zero that looks
   * valid (cubic pr25 dashboard/page:67).
   */
  presentToday: number | null;
  totalEmployees: number | null;
  pendingLeaves: number | null;
  activeProjects: number | null;
  totalProjects: number | null;
  salesMtdFormatted: string;
  openDealsCount: number | null;
  /**
   * Already formatted; "—" when the deal aggregate fails or the amount
   * exceeds the limit.
   */
  openDealsValueFormatted: string;
  netProfitFormatted: string;
  unpaidInvoicesCount: number | null;
  /** null = the deal aggregate failed: the distribution appears unavailable. */
  pipelineSlices: PipelineSlice[] | null;
  activities: DashboardActivityItem[];
  orgName?: string | null;
}

/** KPI figure: null (failed query) shows "—", the same as without a session. */
const kpi = (value: number | null) => (value === null ? "—" : `${value}`);

const QUICK_LINKS = [
  {
    label: "Karyawan",
    desc: "Data SDM & gaji",
    href: "/karyawan",
    icon: Users,
    tone: "bg-status-info-bg text-status-info-fg",
  },
  {
    label: "Presensi",
    desc: "Absensi hari ini",
    href: "/presensi",
    icon: Fingerprint,
    tone: "bg-status-success-bg text-status-success-fg",
  },
  {
    label: "CRM Pipeline",
    desc: "Papan peluang",
    href: "/crm",
    icon: Handshake,
    tone: "bg-status-purple-bg text-status-purple-fg",
  },
  {
    label: "Proyek",
    desc: "Kanban & timesheet",
    href: "/proyek",
    icon: Kanban,
    tone: "bg-status-orange-bg text-status-orange-fg",
  },
  {
    label: "Akuntansi",
    desc: "Jurnal & laporan",
    href: "/akuntansi",
    icon: Landmark,
    tone: "bg-status-teal-bg text-status-teal-fg",
  },
  {
    label: "Kasir POS",
    desc: "Transaksi cepat",
    href: "/pos",
    icon: ShoppingCart,
    tone: "bg-status-warning-bg text-status-warning-fg",
  },
] as const;

const ACTIVITY_ICON = {
  announcement: Megaphone,
  deal: Handshake,
  invoice: Receipt,
  project: Kanban,
} as const;

/**
 * Share of one pipeline slice in percent: by deal value, or by deal count
 * when the total value is zero.
 */
function pipelineShare(
  slice: PipelineSlice,
  totalValue: number,
  totalCount: number,
): number {
  return totalValue > 0
    ? (slice.value / totalValue) * 100
    : totalCount > 0
      ? (slice.count / totalCount) * 100
      : 0;
}

export function DashboardView({
  summary,
}: {
  summary: DashboardSummary | null;
}) {
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Utama"
        title="Dashboard"
        description="Ringkasan aktivitas bisnis Anda hari ini."
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/laporan">Laporan Lintas Modul</Link>
            </Button>
            <Button asChild size="sm">
              <Link href="/crm">
                Buka Pipeline CRM
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </Button>
          </>
        }
      />

      {/* 4 KPI Cards — compact 2x2 on mobile so real operational data fits above fold */}
      <KpiCards summary={summary} />

      {/* Bento Row 1: Equal-height aligned Health + Quick Access */}
      <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
        {summary && <SalesHealthCard summary={summary} />}
        <QuickAccessCard
          className={summary ? "lg:col-span-5" : "lg:col-span-12"}
        />
      </div>

      {/* Bento Row 2: Equal-height aligned Recent Activity + Shortcuts */}
      <div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
        <RecentActivityCard summary={summary} />
        <TaskShortcutsCard />
      </div>
    </div>
  );
}

// KPI Cards: a null summary (no usable session) shows a placeholder per card.
function KpiCards({ summary }: { summary: DashboardSummary | null }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
      <PresenceKpiCard summary={summary} />
      <PendingLeaveKpiCard summary={summary} />
      <ActiveProjectsKpiCard summary={summary} />
      <SalesMtdKpiCard summary={summary} />
    </div>
  );
}

function PresenceKpiCard({ summary }: { summary: DashboardSummary | null }) {
  return (
    <StatCard
      label="Karyawan Hadir"
      value={summary ? kpi(summary.presentToday) : "—"}
      sublabel={
        summary
          ? `dari ${kpi(summary.totalEmployees)} karyawan`
          : "Data presensi hari ini"
      }
      icon={Fingerprint}
      tone={(summary?.presentToday ?? 0) > 0 ? "success" : "neutral"}
      href="/presensi"
    />
  );
}

function PendingLeaveKpiCard({
  summary,
}: {
  summary: DashboardSummary | null;
}) {
  return (
    <StatCard
      label="Cuti Menunggu"
      value={summary ? kpi(summary.pendingLeaves) : "—"}
      sublabel={
        !summary
          ? "Status persetujuan"
          : summary.pendingLeaves === null
            ? // A failed read does not mean all leave has been handled.
              "Data cuti tidak tersedia"
            : summary.pendingLeaves > 0
              ? "Perlu persetujuan"
              : "Semua tertangani"
      }
      icon={CalendarClock}
      tone={(summary?.pendingLeaves ?? 0) > 0 ? "warning" : "neutral"}
      href="/cuti"
    />
  );
}

function ActiveProjectsKpiCard({
  summary,
}: {
  summary: DashboardSummary | null;
}) {
  return (
    <StatCard
      label="Proyek Aktif"
      value={summary ? kpi(summary.activeProjects) : "—"}
      sublabel={
        summary
          ? `dari ${kpi(summary.totalProjects)} proyek`
          : "Proyek berjalan"
      }
      icon={Kanban}
      tone="purple"
      href="/proyek"
    />
  );
}

function SalesMtdKpiCard({ summary }: { summary: DashboardSummary | null }) {
  return (
    <StatCard
      label="Penjualan Bulan Ini"
      value={summary ? summary.salesMtdFormatted : "—"}
      sublabel={
        (summary?.unpaidInvoicesCount ?? 0) > 0
          ? `${summary?.unpaidInvoicesCount} faktur belum lunas`
          : summary
            ? "Pendapatan bulan berjalan"
            : "Pendapatan berjalan"
      }
      icon={TrendingUp}
      tone="brand"
      href="/akuntansi/laporan"
    />
  );
}

function SalesHealthCard({ summary }: { summary: DashboardSummary }) {
  // null = the deal aggregate failed; the distribution is dropped and
// replaced with a note.
  const slices = summary.pipelineSlices;
  const totalPipelineValue = slices?.reduce((acc, s) => acc + s.value, 0) ?? 0;
  const totalPipelineCount = slices?.reduce((acc, s) => acc + s.count, 0) ?? 0;

  return (
    <Card className="lg:col-span-7">
      <CardHeader>
        <CardTitle>Kesehatan Penjualan &amp; Keuangan</CardTitle>
        <CardDescription>
          Distribusi peluang CRM dan ringkasan posisi keuangan bulan berjalan.
        </CardDescription>
        <CardAction>
          <Button asChild variant="ghost" size="sm" className="-mr-2">
            <Link href="/akuntansi">
              Detail
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-start gap-5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3">
          {/* Kotak uang: ukuran angka mengikuti lebar kotak (pola StatCard), jadi
              nominal panjang menyusut, bukan patah di tengah angka. Tanpa
              tracking-tight nominal 12 digit lebarnya 8.85em, jadi faktornya
              11cqw (bukan 11.75cqw StatCard) dan batas bawahnya 11px: pada
              kotak 85px di lebar 1024 angka itu tetap di dalam border. */}
          <div className="@container flex items-baseline justify-between gap-2 rounded-xl border border-border bg-muted/45 px-3.5 py-2.5 sm:block sm:p-3.5 dark:bg-background/60">
            <p className="text-xs text-muted-foreground">
              Nilai Pipeline Aktif
            </p>
            <p className="font-heading font-semibold whitespace-nowrap tabular-nums text-[max(0.6875rem,min(0.875rem,11cqw))] sm:mt-1 sm:text-[max(0.6875rem,min(1rem,11cqw))] xl:text-[max(0.75rem,min(1.125rem,11cqw))]">
              {summary.openDealsValueFormatted}
            </p>
          </div>
          <div className="@container flex items-baseline justify-between gap-2 rounded-xl border border-border bg-muted/45 px-3.5 py-2.5 sm:block sm:p-3.5 dark:bg-background/60">
            <p className="text-xs text-muted-foreground">
              Laba Bersih Berjalan
            </p>
            <p className="font-heading font-semibold whitespace-nowrap tabular-nums text-[max(0.6875rem,min(0.875rem,11cqw))] sm:mt-1 sm:text-[max(0.6875rem,min(1rem,11cqw))] xl:text-[max(0.75rem,min(1.125rem,11cqw))]">
              {summary.netProfitFormatted}
            </p>
          </div>
          <div className="flex items-baseline justify-between gap-2 rounded-xl border border-border bg-muted/45 px-3.5 py-2.5 sm:block sm:p-3.5 dark:bg-background/60">
            <p className="text-xs text-muted-foreground">Faktur Belum Lunas</p>
            <p className="font-heading text-sm font-semibold tabular-nums sm:mt-1 sm:text-base xl:text-lg">
              {kpi(summary.unpaidInvoicesCount)}
            </p>
          </div>
        </div>

        {slices === null ? (
          <p className="border-t border-border pt-4 text-xs text-muted-foreground">
            Distribusi pipeline tidak tersedia.
          </p>
        ) : (
          slices.length > 0 && (
            <PipelineDistribution
              slices={slices}
              totalValue={totalPipelineValue}
              totalCount={totalPipelineCount}
            />
          )
        )}
      </CardContent>
    </Card>
  );
}

// Stacked bar plus legend: one segment per pipeline slice, sized by its share.
function PipelineDistribution({
  slices,
  totalValue,
  totalCount,
}: {
  slices: PipelineSlice[];
  totalValue: number;
  totalCount: number;
}) {
  return (
    <div className="space-y-2.5 border-t border-border pt-4">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">
          Distribusi Nilai Deal ({totalCount} deal)
        </span>
        <span className="font-medium text-muted-foreground tabular-nums">
          Total {formatIDRTotal(totalValue)}
        </span>
      </div>
      <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted">
        {slices.map((slice, idx) => {
          const pct = pipelineShare(slice, totalValue, totalCount);
          if (pct <= 0) return null;
          return (
            <div
              key={slice.label}
              className={`h-full ${slice.colorClass} ${idx === 0 ? "rounded-l-full" : ""} ${idx === slices.length - 1 ? "rounded-r-full" : ""}`}
              style={{ width: `${Math.max(pct, 4)}%` }}
              title={`${slice.label}: ${slice.count} deal (${Math.round(pct)}% nilai)`}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        {slices.map((slice) => {
          const pct = Math.round(pipelineShare(slice, totalValue, totalCount));
          return (
            <span
              key={slice.label}
              className="inline-flex items-center gap-1.5"
            >
              <span
                className={`size-2 rounded-full ${slice.colorClass}`}
                aria-hidden="true"
              />
              <span className="font-medium text-foreground">{slice.label}</span>
              <span className="tabular-nums">
                ({slice.count} deal · {pct}% nilai)
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

function QuickAccessCard({ className }: { className: string }) {
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Akses Cepat</CardTitle>
        <CardDescription>
          Lompat langsung ke modul utama harian Anda.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {QUICK_LINKS.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="group flex items-center gap-3 rounded-xl border border-border bg-muted/45 p-3 transition-colors duration-150 hover:border-border-strong hover:bg-accent/65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card dark:bg-background/60 dark:hover:bg-accent/60"
          >
            <span
              className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${item.tone}`}
              aria-hidden="true"
            >
              <item.icon className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-foreground">
                {item.label}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {item.desc}
              </p>
            </div>
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}

function RecentActivityCard({ summary }: { summary: DashboardSummary | null }) {
  return (
    <Card className="lg:col-span-7">
      <CardHeader>
        <CardTitle>Aktivitas Terbaru</CardTitle>
        <CardDescription>
          Pembaruan terkini dari CRM, faktur, dan pengumuman.
        </CardDescription>
        <CardAction>
          <Button asChild variant="ghost" size="sm" className="-mr-2">
            <Link href="/laporan">
              Laporan
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {!summary || summary.activities.length === 0 ? (
          <EmptyState
            icon={Activity}
            title="Belum ada aktivitas"
            description="Aktivitas akan muncul di sini setelah modul mulai digunakan."
          />
        ) : (
          <div className="divide-y divide-border">
            {summary.activities.map((item) => {
              const Icon = ACTIVITY_ICON[item.kind];
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  className="group -mx-2 flex items-center justify-between gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/50 text-muted-foreground group-hover:text-foreground">
                      <Icon className="size-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground group-hover:text-brand-text">
                        {item.title}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {item.subtitle}
                        {item.meta ? (
                          <span className="ml-1.5 font-semibold tabular-nums text-foreground sm:hidden">
                            · {item.meta}
                          </span>
                        ) : null}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    {item.meta && (
                      <span className="hidden text-xs font-semibold tabular-nums text-foreground sm:inline">
                        {item.meta}
                      </span>
                    )}
                    {item.badge && (
                      <Badge variant={item.badge.variant} dot>
                        {item.badge.label}
                      </Badge>
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TaskShortcutsCard() {
  return (
    <Card className="lg:col-span-5">
      <CardHeader>
        <CardTitle>Pintasan Tugas</CardTitle>
        <CardDescription>
          Aksi operasional yang paling sering digunakan.
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y divide-border">
        {[
          {
            label: "Tambah karyawan baru",
            sub: "Onboarding SDM & gaji pokok",
            href: "/karyawan/baru",
          },
          {
            label: "Buat & kirim faktur penjualan",
            sub: "Posting otomatis jurnal AR",
            href: "/faktur",
          },
          {
            label: "Pantau realisasi anggaran",
            sub: "Bandingkan beban aktual vs budget",
            href: "/akuntansi/anggaran",
          },
          {
            label: "Buka percakapan tim",
            sub: "Chat langsung & grup cabang",
            href: "/obrolan",
          },
        ].map((row) => (
          <Link
            key={row.href}
            href={row.href}
            className="group -mx-2 flex items-center justify-between gap-3 rounded-xl px-2 py-2.5 transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground group-hover:text-brand-text">
                {row.label}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {row.sub}
              </p>
            </div>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
              aria-hidden="true"
            />
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}
