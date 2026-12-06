import { Suspense } from "react";
import { redirect } from "next/navigation";
import { HandCoins, Landmark, PiggyBank, Wallet } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { formatIDR, formatIDRTotal } from "@/lib/money";
import { listEmployees } from "@/lib/repos/hrm-repo";
import { listMembers } from "@/lib/repos/member-repo";
import {
  getSavingsSummary,
  listLoans,
  type LoanStatus,
} from "@/lib/hrm/savings-loans-service";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  LoanRowActions,
  RequestLoanDialog,
  SavingTransactionDialog,
} from "./simpan-pinjam-client";

export const metadata = { title: "Simpanan & Pinjaman" };
export const instant = false;

const LOAN_STATUS_META: Record<
  LoanStatus,
  { label: string; variant: "warning" | "info" | "success" | "destructive" }
> = {
  pending: { label: "Menunggu", variant: "warning" },
  active: { label: "Aktif", variant: "info" },
  paid: { label: "Lunas", variant: "success" },
  rejected: { label: "Ditolak", variant: "destructive" },
};

function formatWIB(date: Date): string {
  const shifted = new Date(date.getTime() + 7 * 60 * 60_000);
  return `${shifted.toISOString().replace("T", " ").slice(0, 16)} WIB`;
}

async function SavingsLoansSection({
  userId,
  orgId,
  isAdmin,
}: {
  userId: string;
  orgId: string;
  isAdmin: boolean;
}) {
  const [savings, loans, members, employees] = await Promise.all([
    getSavingsSummary(userId, orgId),
    listLoans(userId, orgId),
    listMembers(userId, orgId),
    isAdmin ? listEmployees(orgId, { limit: 500 }) : Promise.resolve([]),
  ]);

  const approvers = members
    .filter((m) => hasRole(m.membership.role, "admin") && m.user.id !== userId)
    .map((m) => ({
      id: m.user.id,
      label: `${m.user.name ?? m.user.email} (${m.membership.role})`,
    }));

  const employeeOptions = employees.map((e) => ({
    id: e.id,
    label: `${e.name} (${e.employeeNo})`,
    userId: e.userId,
  }));

  const activeLoans = loans.filter((l) => l.status === "active");
  const activePrincipalTotal = activeLoans.reduce(
    (s, l) => s + l.principalAmount,
    0,
  );
  const monthlyDeductionTotal = activeLoans.reduce(
    (s, l) => s + l.monthlyInstallment,
    0,
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          label={isAdmin ? "Total Saldo Simpanan" : "Saldo Simpanan Anda"}
          value={formatIDRTotal(savings.totalBalance)}
          sublabel={`Setoran ${formatIDRTotal(savings.totalDeposits)} · Penarikan ${formatIDRTotal(savings.totalWithdrawals)}`}
          icon={PiggyBank}
          tone="success"
        />
        <StatCard
          label="Pinjaman Aktif"
          value={formatIDRTotal(activePrincipalTotal)}
          sublabel={`${activeLoans.length} pinjaman berjalan`}
          icon={HandCoins}
          tone="brand"
        />
        <StatCard
          label="Cicilan Bulanan Berjalan"
          value={formatIDRTotal(monthlyDeductionTotal)}
          sublabel="Total angsuran aktif per bulan"
          icon={Wallet}
          tone="teal"
        />
      </div>

      <Tabs defaultValue="loans" className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="loans">Pinjaman ({loans.length})</TabsTrigger>
            <TabsTrigger value="savings">
              Simpanan ({savings.entries.length})
            </TabsTrigger>
          </TabsList>
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && <SavingTransactionDialog employees={employeeOptions} />}
            <RequestLoanDialog
              approvers={approvers}
              employees={employeeOptions}
              isAdmin={isAdmin}
            />
          </div>
        </div>

        <TabsContent value="loans">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Daftar Pinjaman & Progres Cicilan
              </CardTitle>
              <CardDescription>
                Pantau pengajuan pinjaman, jadwal persetujuan, dan pelunasan
                angsuran bulanan.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {loans.length === 0 ? (
                <EmptyState
                  icon={HandCoins}
                  title="Belum ada pengajuan pinjaman"
                  description="Ajukan pinjaman baru melalui tombol Ajukan Pinjaman di atas."
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Karyawan</TableHead>
                      <TableHead className="text-right">Pokok</TableHead>
                      <TableHead className="text-right">Cicilan/Bln</TableHead>
                      <TableHead>Progres</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Aksi</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {loans.map((l) => {
                      const meta = LOAN_STATUS_META[l.status];
                      const pct = Math.min(
                        100,
                        Math.round(
                          (l.installmentsPaid / l.installmentsTotal) * 100,
                        ),
                      );
                      const canApprove =
                        isAdmin &&
                        l.status === "pending" &&
                        l.currentApproverId === userId;
                      const canRecordInstallment =
                        isAdmin && l.status === "active";

                      return (
                        <TableRow key={l.id}>
                          <TableCell>
                            <span className="font-medium text-foreground">
                              {l.employeeName}
                            </span>
                            <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                              {l.employeeNo}
                            </span>
                            {l.purpose && (
                              <span className="block text-xs text-muted-foreground">
                                {l.purpose}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatIDR(l.principalAmount)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatIDR(l.monthlyInstallment)}
                          </TableCell>
                          <TableCell className="min-w-36">
                            <div className="space-y-1">
                              <div className="flex justify-between text-xs tabular-nums">
                                <span>
                                  {l.installmentsPaid} / {l.installmentsTotal}{" "}
                                  bln
                                </span>
                                <span className="text-muted-foreground">
                                  {pct}%
                                </span>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                <div
                                  className="h-full rounded-full bg-brand transition-[width]"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant={meta.variant} dot>
                              {meta.label}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <LoanRowActions
                              loanId={l.id}
                              canApprove={canApprove}
                              canRecordInstallment={canRecordInstallment}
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
        </TabsContent>

        <TabsContent value="savings" className="space-y-6">
          {isAdmin && savings.employeeBalances.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Ringkasan Saldo per Karyawan
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {savings.employeeBalances.map((b) => (
                    <div
                      key={b.employeeId}
                      className="flex items-center justify-between rounded-xl border border-border bg-muted/25 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-foreground">
                          {b.employeeName}
                        </p>
                        <p className="text-xs text-muted-foreground tabular-nums">
                          {b.employeeNo}
                        </p>
                      </div>
                      <span className="font-semibold text-foreground tabular-nums">
                        {formatIDRTotal(b.balance)}
                      </span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Buku Mutasi Simpanan</CardTitle>
            </CardHeader>
            <CardContent>
              {savings.entries.length === 0 ? (
                <EmptyState
                  icon={Landmark}
                  title="Belum ada transaksi simpanan"
                  description="Setoran dan penarikan simpanan karyawan akan tercatat di sini."
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Waktu</TableHead>
                      <TableHead>Karyawan</TableHead>
                      <TableHead>Jenis</TableHead>
                      <TableHead className="text-right">Nominal</TableHead>
                      <TableHead>Keterangan</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {savings.entries.map((e) => (
                      <TableRow key={e.id}>
                        <TableCell className="whitespace-nowrap text-xs tabular-nums">
                          {formatWIB(e.recordedAt)}
                        </TableCell>
                        <TableCell className="font-medium">
                          {e.employeeName}
                          <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                            {e.employeeNo}
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              e.kind === "deposit" ? "success" : "warning"
                            }
                            dot
                          >
                            {e.kind === "deposit" ? "Setoran" : "Penarikan"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {e.kind === "deposit" ? "+" : "-"}
                          {formatIDR(e.amount)}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {e.note ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function SavingsLoansSkeleton() {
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

export default async function SimpanPinjamPage() {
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
        title="Simpanan & Pinjaman"
        description="Kelola saldo simpanan karyawan, pengajuan pinjaman internal, dan pembayaran cicilan."
      />
      <Suspense fallback={<SavingsLoansSkeleton />}>
        <SavingsLoansSection
          userId={ids.userId}
          orgId={ids.orgId}
          isAdmin={isAdmin}
        />
      </Suspense>
    </div>
  );
}
