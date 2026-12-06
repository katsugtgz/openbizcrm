import { Suspense } from "react";
import { redirect } from "next/navigation";
import { Banknote, CheckCircle2, Clock3, ReceiptText } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { formatIDRTotal } from "@/lib/money";
import { listEmployees } from "@/lib/repos/hrm-repo";
import { listMembers } from "@/lib/repos/member-repo";
import {
  canDisburseClaim,
  listReimbursements,
  type ClaimDisplayStatus,
} from "@/lib/hrm/reimbursement-service";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  ReimbursementRowActions,
  SubmitReimbursementDialog,
} from "./reimbursement-client";

export const metadata = { title: "Reimbursement & Kas Bon" };
export const instant = false;

const STATUS_META: Record<
  ClaimDisplayStatus,
  { label: string; variant: "warning" | "info" | "destructive" | "success" }
> = {
  pending: { label: "Menunggu", variant: "warning" },
  approved: { label: "Disetujui", variant: "info" },
  rejected: { label: "Ditolak", variant: "destructive" },
  paid: { label: "Dibayar", variant: "success" },
};

async function ReimbursementSection({
  userId,
  orgId,
  isAdmin,
}: {
  userId: string;
  orgId: string;
  isAdmin: boolean;
}) {
  const [rows, members, employees] = await Promise.all([
    listReimbursements(userId, orgId),
    listMembers(userId, orgId),
    isAdmin ? listEmployees(orgId, { limit: 500 }) : Promise.resolve([]),
  ]);

  const approvers = members
    .filter((m) => hasRole(m.membership.role, "admin") && m.user.id !== userId)
    .map((m) => ({
      id: m.user.id,
      label: `${m.user.name ?? m.user.email} (${m.membership.role})`,
    }));

  const pendingTotal = rows
    .filter((r) => r.displayStatus === "pending")
    .reduce((s, r) => s + r.amount, 0);
  const approvedUnpaidTotal = rows
    .filter((r) => r.displayStatus === "approved")
    .reduce((s, r) => s + r.amount, 0);
  const paidTotal = rows
    .filter((r) => r.displayStatus === "paid")
    .reduce((s, r) => s + r.amount, 0);
  const todayISO = jakartaDateISO(new Date());

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          label="Menunggu Persetujuan"
          value={formatIDRTotal(pendingTotal)}
          sublabel="Total nominal pengajuan pending"
          icon={Clock3}
          tone="warning"
        />
        <StatCard
          label="Siap Dibayar"
          value={formatIDRTotal(approvedUnpaidTotal)}
          sublabel="Disetujui, menunggu pencairan"
          icon={Banknote}
          tone="brand"
        />
        <StatCard
          label="Sudah Dibayar"
          value={formatIDRTotal(paidTotal)}
          sublabel="Total pencairan selesai"
          icon={CheckCircle2}
          tone="success"
        />
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base">
            Daftar Pengajuan Reimbursement & Kas Bon
          </CardTitle>
          <SubmitReimbursementDialog
            approvers={approvers}
            employees={employees.map((e) => ({
              id: e.id,
              label: `${e.name} (${e.employeeNo})`,
              userId: e.userId,
            }))}
            isAdmin={isAdmin}
            todayISO={todayISO}
          />
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <EmptyState
              icon={ReceiptText}
              title="Belum ada pengajuan reimbursement/kas bon"
              description="Ajukan klaim biaya dinas atau kas bon melalui tombol di kanan atas."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Karyawan</TableHead>
                  <TableHead>Jenis</TableHead>
                  <TableHead>Keperluan</TableHead>
                  <TableHead>Tanggal</TableHead>
                  <TableHead className="text-right">Nominal</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const meta = STATUS_META[r.displayStatus];
                  const canApprove =
                    isAdmin &&
                    r.approvalStatus === "pending" &&
                    r.currentApproverId === userId;
                  const canPay =
                    isAdmin && canDisburseClaim(r.approvalStatus, r.paidAt);

                  return (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium">
                        {r.employeeName}
                        <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                          {r.employeeNo}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={r.kind === "kasbon" ? "purple" : "neutral"}
                        >
                          {r.kind === "kasbon" ? "Kas Bon" : "Reimbursement"}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <span className="font-medium">{r.title}</span>
                        {r.notes && (
                          <span className="block text-xs text-muted-foreground">
                            {r.notes}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">
                        {r.expenseDate}
                      </TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {formatIDRTotal(r.amount)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={meta.variant} dot>
                          {meta.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <ReimbursementRowActions
                          id={r.id}
                          canApprove={canApprove}
                          canPay={canPay}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ReimbursementSkeleton() {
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

export default async function ReimbursementPage() {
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
        title="Reimbursement & Kas Bon"
        description="Kelola klaim penggantian biaya, uang muka kas bon, persetujuan, dan status pencairan."
      />
      <Suspense fallback={<ReimbursementSkeleton />}>
        <ReimbursementSection
          userId={ids.userId}
          orgId={ids.orgId}
          isAdmin={isAdmin}
        />
      </Suspense>
    </div>
  );
}
