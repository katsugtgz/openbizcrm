import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import {
  Fingerprint,
  GraduationCap,
  Handshake,
  Megaphone,
  TrendingUp,
} from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { listAnnouncements, listCourses } from "@/lib/review/service";
import { listAttendances } from "@/lib/repos/hrm-repo";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { listDeals } from "@/lib/repos/crm-repo";
import { financialReports } from "@/lib/accounting/service";
import { formatIDR } from "@/lib/money";
import { db } from "@/db";
import { courseCompletions } from "@/db/schema";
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
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  await requireOrgRole(ids.userId, ids.orgId, "member");

  const today = jakartaDateISO(new Date());
  const [
    completions,
    attendancesToday,
    deals,
    reports,
    courses,
    announcements,
  ] = await Promise.all([
    db
      .selectDistinct({ courseId: courseCompletions.courseId })
      .from(courseCompletions)
      .where(eq(courseCompletions.orgId, ids.orgId)),
    listAttendances(ids.orgId, { from: today, to: today }),
    listDeals(ids.orgId),
    financialReports(ids.orgId, today.slice(0, 7)).catch(
      () => "error" as const,
    ),
    listCourses(ids.orgId),
    listAnnouncements(ids.orgId),
  ]);
  const revenueMtd: number | "error" | null =
    reports === "error"
      ? "error"
      : reports
        ? reports.income.revenue.reduce<number>((s, r) => s + r.balance, 0)
        : null;
  const openDeals = deals.filter((d) => d.status === "open");
  const openValue = openDeals.reduce((s, d) => s + d.value, 0);
  const presentCount = attendancesToday.filter((a) =>
    ["ontime", "late", "wfh"].includes(a.status),
  ).length;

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
          value={`${openDeals.length}`}
          sublabel={`nilai total ${formatIDR(openValue)}`}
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
                : formatIDR(revenueMtd)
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
          value={`${completions.length}`}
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
              {announcements.slice(0, 5).map((a) => (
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
