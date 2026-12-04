import { Suspense } from "react";
import { redirect } from "next/navigation";
import { CalendarCheck2, Clock3, Globe, Laptop } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { listEmployees } from "@/lib/repos/hrm-repo";
import { listMembers } from "@/lib/repos/member-repo";
import {
  listActiveRemoteStaff,
  listRemoteRequests,
} from "@/lib/hrm/wfh-service";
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
import { WfhApprovalButtons, WfhRequestForm } from "./wfh-client";

export const metadata = { title: "WFH / WFA" };
export const instant = false;

const STATUS_VARIANT: Record<string, "warning" | "success" | "destructive"> = {
  pending: "warning",
  approved: "success",
  rejected: "destructive",
};

const STATUS_LABEL: Record<string, string> = {
  pending: "Menunggu",
  approved: "Disetujui",
  rejected: "Ditolak",
};

async function WfhSection({
  userId,
  orgId,
  isAdmin,
}: {
  userId: string;
  orgId: string;
  isAdmin: boolean;
}) {
  const todayISO = jakartaDateISO(new Date());
  const [requests, activeToday, members, employees] = await Promise.all([
    listRemoteRequests(userId, orgId),
    listActiveRemoteStaff(userId, orgId, todayISO),
    listMembers(userId, orgId),
    isAdmin ? listEmployees(orgId, { limit: 500 }) : Promise.resolve([]),
  ]);

  const approvers = members
    .filter((m) => hasRole(m.membership.role, "admin") && m.user.id !== userId)
    .map((m) => ({
      id: m.user.id,
      label: `${m.user.name ?? m.user.email} (${m.membership.role})`,
    }));

  const pendingCount = requests.filter((r) => r.status === "pending").length;

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          label="Aktif WFH / WFA Hari Ini"
          value={activeToday.length}
          sublabel={`Per ${todayISO} WIB`}
          icon={Laptop}
          tone="teal"
        />
        <StatCard
          label="Menunggu Persetujuan"
          value={pendingCount}
          sublabel="Pengajuan dalam antrean"
          icon={Clock3}
          tone="warning"
        />
        <StatCard
          label="Total Pengajuan"
          value={requests.length}
          sublabel="Tanpa memotong jatah cuti"
          icon={CalendarCheck2}
          tone="brand"
        />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Ajukan WFH / WFA</CardTitle>
            <CardDescription>
              Pengajuan kerja jarak jauh diverifikasi oleh atasan tanpa memotong
              saldo cuti atau izin.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <WfhRequestForm
              approvers={approvers}
              employees={employees.map((e) => ({
                id: e.id,
                label: `${e.name} (${e.employeeNo})`,
                userId: e.userId,
              }))}
              isAdmin={isAdmin}
              todayISO={todayISO}
            />
          </CardContent>
        </Card>

        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle className="text-base">Staf Remote Hari Ini</CardTitle>
            <CardDescription>
              Karyawan dengan izin WFH/WFA aktif pada {todayISO}.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {activeToday.length === 0 ? (
              <EmptyState
                icon={Globe}
                title="Belum ada staf WFH/WFA"
                description="Semua staf terjadwal bekerja dari kantor hari ini."
              />
            ) : (
              <div className="space-y-2.5">
                {activeToday.map((s) => (
                  <div
                    key={s.requestId}
                    className="flex items-start justify-between gap-2 rounded-xl border border-border bg-muted/25 px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {s.employeeName}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {s.reason ?? `${s.startDate} s/d ${s.endDate}`}
                      </p>
                    </div>
                    <Badge
                      variant={s.mode === "wfa" ? "purple" : "teal"}
                      className="uppercase"
                    >
                      {s.mode}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Riwayat & Antrean Persetujuan WFH/WFA
          </CardTitle>
        </CardHeader>
        <CardContent>
          {requests.length === 0 ? (
            <EmptyState
              icon={Laptop}
              title="Belum ada pengajuan WFH/WFA"
              description="Ajukan permohonan kerja jarak jauh lewat formulir di atas."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Karyawan</TableHead>
                  <TableHead>Mode</TableHead>
                  <TableHead>Tanggal</TableHead>
                  <TableHead className="text-right">Hari</TableHead>
                  <TableHead>Keterangan</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {requests.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">
                      {r.employeeName}
                      <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                        {r.employeeNo}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={r.mode === "wfa" ? "purple" : "teal"}
                        className="uppercase"
                      >
                        {r.mode}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {r.startDate} s/d {r.endDate}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.days}
                    </TableCell>
                    <TableCell className="max-w-xs truncate text-xs text-muted-foreground">
                      {r.reason ?? "—"}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={STATUS_VARIANT[r.status] ?? "neutral"}
                        dot
                      >
                        {STATUS_LABEL[r.status] ?? r.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {isAdmin &&
                      r.status === "pending" &&
                      r.currentApproverId === userId ? (
                        <WfhApprovalButtons requestId={r.id} />
                      ) : (
                        "—"
                      )}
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

function WfhSkeleton() {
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

export default async function WfhPage() {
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
        title="WFH / WFA"
        description="Ajukan Work From Home atau Work From Anywhere, pantau antrean persetujuan, dan lihat tim yang bekerja jarak jauh hari ini."
      />
      <Suspense fallback={<WfhSkeleton />}>
        <WfhSection userId={ids.userId} orgId={ids.orgId} isAdmin={isAdmin} />
      </Suspense>
    </div>
  );
}
