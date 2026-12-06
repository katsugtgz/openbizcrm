import { Suspense } from "react";
import { redirect } from "next/navigation";
import { CalendarClock, Clock, Users } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { listEmployees } from "@/lib/repos/hrm-repo";
import { listBranches } from "@/lib/repos/branch-repo";
import { listOrgShifts, listShiftAssignments } from "@/lib/hrm/shifts-service";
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
import {
  AssignShiftForm,
  CreateShiftDialog,
  ShiftAssignmentRowActions,
} from "./shift-client";

export const metadata = { title: "Shift Kerja" };
export const instant = false;

type OrgShiftItem = Awaited<ReturnType<typeof listOrgShifts>>[number];
type ShiftAssignmentItem = Awaited<
  ReturnType<typeof listShiftAssignments>
>[number];

function ShiftStatCards({
  shiftsCount,
  assignments,
  isAdmin,
}: {
  shiftsCount: number;
  assignments: ShiftAssignmentItem[];
  isAdmin: boolean;
}) {
  const latest = assignments[0];
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <StatCard
        label="Definisi Shift"
        value={shiftsCount}
        sublabel="Pola jam kerja organisasi"
        icon={Clock}
        tone="brand"
      />
      <StatCard
        label={isAdmin ? "Total Penugasan Shift" : "Jadwal Shift Anda"}
        value={assignments.length}
        sublabel={
          isAdmin
            ? "Riwayat & jadwal aktif karyawan"
            : "Penugasan shift untuk akun Anda"
        }
        icon={CalendarClock}
        tone="teal"
      />
      <StatCard
        label="Shift Terbaru"
        value={
          latest
            ? `${latest.shiftName} (${latest.startTime}–${latest.endTime})`
            : "—"
        }
        sublabel={
          latest ? `Efektif ${latest.effectiveDate}` : "Belum ada penugasan"
        }
        icon={Users}
        tone="neutral"
      />
    </div>
  );
}

function ShiftDefinitionsCard({
  shifts,
  isAdmin,
}: {
  shifts: OrgShiftItem[];
  isAdmin: boolean;
}) {
  return (
    <Card className="lg:col-span-1">
      <CardHeader>
        <CardTitle className="text-base">Daftar Shift</CardTitle>
        <CardDescription>
          Jadwal baku masuk & pulang kerja organisasi.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {shifts.length === 0 ? (
          <EmptyState
            icon={Clock}
            title="Belum ada shift"
            description={
              isAdmin
                ? "Tambahkan definisi shift kerja pertama melalui tombol di atas."
                : "Admin belum mengonfigurasi shift kerja."
            }
          />
        ) : (
          <div className="space-y-2.5">
            {shifts.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between rounded-xl border border-border bg-muted/25 px-3.5 py-2.5"
              >
                <span className="font-medium text-foreground">{s.name}</span>
                <Badge variant="info" className="font-mono tabular-nums">
                  {s.startTime} – {s.endTime}
                </Badge>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ShiftAssignmentsCard({
  assignments,
  shiftOptions,
  branchOptions,
  isAdmin,
}: {
  assignments: ShiftAssignmentItem[];
  shiftOptions: Array<{ id: string; label: string }>;
  branchOptions: Array<{ id: string; label: string }>;
  isAdmin: boolean;
}) {
  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle className="text-base">
          {isAdmin ? "Jadwal Shift Karyawan" : "Riwayat Shift Saya"}
        </CardTitle>
        <CardDescription>
          {isAdmin
            ? "Daftar penugasan shift per karyawan dan tanggal efektif."
            : "Jadwal shift yang ditetapkan HR untuk Anda."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {assignments.length === 0 ? (
          <EmptyState
            icon={CalendarClock}
            title="Belum ada penugasan shift"
            description={
              isAdmin
                ? "Gunakan formulir di bawah untuk menetapkan shift ke karyawan."
                : "Belum ada penugasan shift untuk akun Anda."
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {isAdmin && <TableHead>Karyawan</TableHead>}
                <TableHead>Shift</TableHead>
                <TableHead>Jam Kerja</TableHead>
                <TableHead className="hidden sm:table-cell">Cabang</TableHead>
                <TableHead>Efektif</TableHead>
                {isAdmin && <TableHead className="text-right">Aksi</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {assignments.map((a) => (
                <TableRow key={a.id}>
                  {isAdmin && (
                    <TableCell className="font-medium">
                      {a.employeeName}
                      <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                        {a.employeeNo}
                      </span>
                    </TableCell>
                  )}
                  <TableCell>{a.shiftName}</TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">
                    {a.startTime} – {a.endTime}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    {a.branchName ?? "—"}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {a.effectiveDate}
                  </TableCell>
                  {isAdmin && (
                    <TableCell className="text-right">
                      <ShiftAssignmentRowActions
                        assignmentId={a.id}
                        employeeName={a.employeeName}
                        currentShiftId={a.shiftId}
                        currentBranchId={a.branchId}
                        currentEffectiveDate={a.effectiveDate}
                        shifts={shiftOptions}
                        branches={branchOptions}
                      />
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

async function ShiftSection({
  userId,
  orgId,
  isAdmin,
}: {
  userId: string;
  orgId: string;
  isAdmin: boolean;
}) {
  const [shifts, assignments, employees, branches] = await Promise.all([
    listOrgShifts(userId, orgId),
    listShiftAssignments(userId, orgId),
    isAdmin ? listEmployees(orgId, { limit: 500 }) : Promise.resolve([]),
    isAdmin ? listBranches(userId, orgId) : Promise.resolve([]),
  ]);
  const todayISO = jakartaDateISO(new Date());
  const shiftOptions = shifts.map((s) => ({
    id: s.id,
    label: `${s.name} (${s.startTime}–${s.endTime})`,
  }));
  const branchOptions = branches.map((b) => ({ id: b.id, label: b.name }));

  return (
    <div className="flex flex-col gap-6">
      <ShiftStatCards
        shiftsCount={shifts.length}
        assignments={assignments}
        isAdmin={isAdmin}
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <ShiftDefinitionsCard shifts={shifts} isAdmin={isAdmin} />
        <ShiftAssignmentsCard
          assignments={assignments}
          shiftOptions={shiftOptions}
          branchOptions={branchOptions}
          isAdmin={isAdmin}
        />
      </div>

      {isAdmin && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Tetapkan Shift Karyawan</CardTitle>
            <CardDescription>
              Pilih karyawan, shift, cabang opsional, dan tanggal mulai berlaku.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AssignShiftForm
              employees={employees.map((e) => ({
                id: e.id,
                label: `${e.name} (${e.employeeNo})`,
              }))}
              shifts={shiftOptions}
              branches={branchOptions}
              todayISO={todayISO}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ShiftSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28 w-full rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-72 w-full rounded-2xl" />
    </div>
  );
}

export default async function ShiftPage() {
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
        title="Shift Kerja"
        description="Kelola definisi jam kerja dan penugasan shift karyawan per cabang."
        actions={isAdmin ? <CreateShiftDialog /> : undefined}
      />
      <Suspense fallback={<ShiftSkeleton />}>
        <ShiftSection userId={ids.userId} orgId={ids.orgId} isAdmin={isAdmin} />
      </Suspense>
    </div>
  );
}
