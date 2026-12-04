import {
  Fingerprint,
  GraduationCap,
  Handshake,
  Megaphone,
  TrendingUp,
} from "lucide-react";
import { jakartaDateISO } from "@/lib/date";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import { incomeStatement } from "@/lib/accounting/service";
import { listAnnouncements } from "@/lib/announcements/service";
import { countPresentToday } from "@/lib/attendance/service";
import { getDealStats } from "@/lib/deals/service";
import { countCompletedCourses, listCourses } from "@/lib/lms/service";
import { formatIDRTotal } from "@/lib/money";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata = { title: "Laporan" };

export const instant = false;

export default async function LaporanPage() {
  const { orgId } = await requireWorkspaceSession("member");

  const today = jakartaDateISO(new Date());
  const [
    completedCount,
    presentCount,
    dealStats,
    income,
    courses,
    announcements,
  ] = await Promise.all([
    countCompletedCourses(orgId),
    countPresentToday(orgId, today),
    getDealStats(orgId),
    incomeStatement(orgId, today.slice(0, 7)).catch(() => "error" as const),
    listCourses(orgId),
    listAnnouncements(orgId, { limit: 5 }),
  ]);
  const revenueMtd: number | "error" | null =
    income === "error"
      ? "error"
      : income
        ? income.revenue.reduce<number>((s, r) => s + r.balance, 0)
        : null;
  const openDeals = dealStats.open;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Utama"
        title="Laporan"
        description="Ringkasan performa lintas modul organisasi secara real-time."
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Presensi Hari Ini"
          value={`${presentCount}`}
          sublabel="karyawan tercatat hadir"
          icon={Fingerprint}
          tone="success"
          href="/presensi"
        />
        <StatCard
          label="Deal Terbuka"
          value={`${openDeals.count}`}
          sublabel={`nilai total ${formatIDRTotal(openDeals.value)}`}
          icon={Handshake}
          tone="brand"
          href="/crm"
        />
        <StatCard
          label="Pendapatan Bulan Ini"
          value={
            revenueMtd === "error"
              ? "Tidak tersedia"
              : revenueMtd === null
                ? "—"
                : formatIDRTotal(revenueMtd)
          }
          sublabel={
            revenueMtd === "error"
              ? "gagal memuat data akuntansi"
              : "akumulasi akun pendapatan (MTD)"
          }
          icon={TrendingUp}
          tone={revenueMtd === "error" ? "error" : "brand"}
          href="/akuntansi/laporan"
        />
        <StatCard
          label="Kursus Selesai"
          value={`${completedCount}`}
          sublabel={`dari ${courses.length} kursus`}
          icon={GraduationCap}
          tone="neutral"
          href="/lms"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Pengumuman Terbaru</CardTitle>
          <CardDescription>5 pengumuman internal terakhir.</CardDescription>
        </CardHeader>
        <CardContent>
          {announcements.length === 0 ? (
            <EmptyState
              icon={Megaphone}
              title="Belum ada pengumuman"
              description="Pengumuman internal organisasi akan tampil di sini."
            />
          ) : (
            <div className="divide-y divide-border">
              {announcements.map((a) => (
                <div key={a.id} className="py-3 first:pt-0 last:pb-0">
                  <p className="text-sm font-semibold text-foreground">
                    {a.title}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {a.body}
                  </p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
