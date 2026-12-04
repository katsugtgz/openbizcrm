import { Suspense } from "react";
import { redirect } from "next/navigation";
import { CalendarCheck, Compass, MapPin } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { listEmployees } from "@/lib/repos/hrm-repo";
import { listFieldVisits } from "@/lib/hrm/visits-service";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { VisitLogForm } from "./visit-form";

export const metadata = { title: "Kunjungan Lapangan" };
export const instant = false;

function formatWIB(date: Date): string {
  const shifted = new Date(date.getTime() + 7 * 60 * 60_000);
  return `${shifted.toISOString().replace("T", " ").slice(0, 16)} WIB`;
}

async function VisitsSection({
  userId,
  orgId,
  isAdmin,
}: {
  userId: string;
  orgId: string;
  isAdmin: boolean;
}) {
  const [visits, employees] = await Promise.all([
    listFieldVisits(userId, orgId),
    isAdmin ? listEmployees(orgId, { limit: 500 }) : Promise.resolve([]),
  ]);

  const todayISO = jakartaDateISO(new Date());
  const visitsToday = visits.filter(
    (v) => jakartaDateISO(v.visitedAt) === todayISO,
  ).length;
  const withGps = visits.filter((v) => v.latitude && v.longitude).length;

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          label="Total Kunjungan"
          value={visits.length}
          sublabel={isAdmin ? "Seluruh karyawan" : "Riwayat kunjungan Anda"}
          icon={MapPin}
          tone="brand"
        />
        <StatCard
          label="Kunjungan Hari Ini"
          value={visitsToday}
          sublabel={`Tanggal ${todayISO} WIB`}
          icon={CalendarCheck}
          tone="teal"
        />
        <StatCard
          label="Dengan Koordinat GPS"
          value={withGps}
          sublabel="Terverifikasi titik latitude/longitude"
          icon={Compass}
          tone="success"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Catat Kunjungan Lapangan</CardTitle>
          <CardDescription>
            Ambil koordinat GPS otomatis atau isi lokasi kunjungan secara
            manual.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <VisitLogForm
            employees={employees.map((e) => ({
              id: e.id,
              label: `${e.name} (${e.employeeNo})`,
            }))}
            isAdmin={isAdmin}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Riwayat Kunjungan</CardTitle>
        </CardHeader>
        <CardContent>
          {visits.length === 0 ? (
            <EmptyState
              icon={MapPin}
              title="Belum ada kunjungan tercatat"
              description="Gunakan formulir di atas untuk mencatat kunjungan klien atau survei lapangan."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Waktu</TableHead>
                  {isAdmin && <TableHead>Karyawan</TableHead>}
                  <TableHead>Klien / Tujuan</TableHead>
                  <TableHead>Lokasi</TableHead>
                  <TableHead className="hidden md:table-cell">
                    Koordinat GPS
                  </TableHead>
                  <TableHead className="hidden lg:table-cell">
                    Catatan
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visits.map((v) => (
                  <TableRow key={v.id}>
                    <TableCell className="whitespace-nowrap text-xs tabular-nums">
                      {formatWIB(v.visitedAt)}
                    </TableCell>
                    {isAdmin && (
                      <TableCell className="font-medium">
                        {v.employeeName}
                        <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                          {v.employeeNo}
                        </span>
                      </TableCell>
                    )}
                    <TableCell className="font-medium">
                      {v.clientName}
                    </TableCell>
                    <TableCell>{v.locationLabel}</TableCell>
                    <TableCell className="hidden md:table-cell">
                      {v.latitude && v.longitude ? (
                        <Badge
                          variant="info"
                          className="font-mono text-[11px] tabular-nums"
                        >
                          {v.latitude}, {v.longitude}
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          Manual
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="hidden max-w-xs truncate text-xs text-muted-foreground lg:table-cell">
                      {v.notes ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function VisitsSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28 w-full rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-80 w-full rounded-2xl" />
    </div>
  );
}

export default async function KunjunganPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { role } = await requireOrgRole(ids.userId, ids.orgId, "member");
  const isAdmin = hasRole(role, "admin");

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="SDM & Tim"
        title="Kunjungan Lapangan"
        description="Catat aktivitas kunjungan klien, lokasi lapangan, dan koordinat GPS tim."
      />
      <Suspense fallback={<VisitsSkeleton />}>
        <VisitsSection
          userId={ids.userId}
          orgId={ids.orgId}
          isAdmin={isAdmin}
        />
      </Suspense>
    </div>
  );
}
