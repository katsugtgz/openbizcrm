import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import {
  Bell,
  BellOff,
  Pencil,
  UserCheck,
  UserPlus,
  Users,
  UserX,
} from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import {
  EMPLOYEE_LIST_DEFAULT_LIMIT,
  getEmployeeStats,
  listEmployees,
} from "@/lib/repos/hrm-repo";
import { formatIDR } from "@/lib/money";
import { formatTaxStatus } from "@/lib/hrm/tax-status";
import { getOrgWaNotifyEnabled } from "@/lib/repos/org-repo";
import { KaryawanToasts } from "./toasts";
import { toggleOrgWaNotifyAction } from "./actions";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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

const STATUS_VARIANT: Record<
  string,
  "success" | "neutral" | "destructive"
> = {
  active: "success",
  resigned: "neutral",
  suspended: "destructive",
};

const STATUS_LABEL: Record<string, string> = {
  active: "Aktif",
  resigned: "Resign",
  suspended: "Ditangguhkan",
};

function initialsOf(name: string) {
  return (
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? "")
      .join("") || "K"
  );
}

async function EmployeeTable({
  orgId,
  showSalary,
}: {
  orgId: string;
  showSalary: boolean;
}) {
  // Statistic cards come from the whole-org aggregate (no cap); the list
  // below remains the first 500 employees.
  const [rows, stats] = await Promise.all([
    listEmployees(orgId, { limit: EMPLOYEE_LIST_DEFAULT_LIMIT + 1 }),
    getEmployeeStats(orgId),
  ]);
  const truncated = rows.length > EMPLOYEE_LIST_DEFAULT_LIMIT;
  const employees = rows.slice(0, EMPLOYEE_LIST_DEFAULT_LIMIT);

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        <StatCard
          label="Total Karyawan"
          value={stats.total}
          sublabel={
            truncated
              ? `Seluruh organisasi, daftar ${EMPLOYEE_LIST_DEFAULT_LIMIT} pertama`
              : "Terdaftar di direktori"
          }
          icon={Users}
          tone="brand"
        />
        <StatCard
          label="Karyawan Aktif"
          value={stats.active}
          sublabel="Status kerja berjalan"
          icon={UserCheck}
          tone="success"
        />
        <StatCard
          label="Nonaktif / Resign"
          value={stats.inactive}
          sublabel="Nonaktif atau ditangguhkan"
          icon={UserX}
          tone="neutral"
          className="col-span-2 sm:col-span-1"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Daftar Karyawan</CardTitle>
          <CardDescription>
            {truncated
              ? `Menampilkan ${EMPLOYEE_LIST_DEFAULT_LIMIT} karyawan pertama (batas baca) — paginasi menyusul.`
              : `${employees.length} karyawan tercatat pada organisasi ini.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {employees.length === 0 ? (
            <EmptyState
              icon={Users}
              title="Belum ada karyawan"
              description="Tambahkan karyawan pertama Anda untuk mulai mengelola presensi, cuti, dan penggajian."
              action={
                <Button asChild size="sm">
                  <Link href="/karyawan/baru">
                    <UserPlus className="size-4" aria-hidden="true" />
                    Tambah Karyawan
                  </Link>
                </Button>
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="hidden sm:table-cell sm:w-20 sm:px-2.5 xl:w-28 lg:px-3.5">
                    ID Karyawan
                  </TableHead>
                  <TableHead className="px-2.5 lg:px-3.5">Nama</TableHead>
                  <TableHead className="hidden sm:table-cell sm:w-20 sm:px-2.5 xl:w-28 lg:px-3.5">
                    Status
                  </TableHead>
                  <TableHead className="hidden md:table-cell md:w-16 md:px-2.5 xl:w-24 lg:px-3.5">
                    Pajak
                  </TableHead>
                  <TableHead className="px-2 text-right sm:w-28 sm:px-2.5 xl:w-40 lg:px-3.5">
                    Gaji Pokok
                  </TableHead>
                  <TableHead className="w-10 px-1.5 text-right sm:w-16 sm:px-2.5 xl:w-24 lg:px-3.5">
                    Aksi
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {employees.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="hidden font-mono text-xs text-muted-foreground tabular-nums sm:table-cell sm:px-2.5 lg:px-3.5">
                      {e.employeeNo}
                    </TableCell>
                    {/* Nama panjang boleh melipat sampai xl: satu baris
                        (nowrap) membuat tabel meluber di 700–1279px.
                        wrap-anywhere (bukan break-words) juga memenggal
                        satu kata panjang tanpa spasi: lebar minimumnya ikut
                        menyusut. */}
                    <TableCell className="px-2.5 whitespace-normal lg:px-3.5 xl:whitespace-nowrap">
                      <Link
                        className="group inline-flex items-center gap-2 rounded-md font-medium wrap-anywhere text-foreground hover:text-brand-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:gap-2.5"
                        href={`/karyawan/${e.id}`}
                      >
                        <Avatar className="hidden size-7 shrink-0 border border-border sm:inline-flex">
                          <AvatarFallback className="bg-muted text-[11px] font-semibold text-foreground">
                            {initialsOf(e.name)}
                          </AvatarFallback>
                        </Avatar>
                        <span className="flex flex-col gap-1 md:block">
                          <span className="group-hover:underline">
                            {e.name}
                          </span>
                          <span className="flex flex-wrap items-center gap-1 md:hidden">
                            <span className="inline-flex items-center gap-1 sm:hidden">
                              <span className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums">
                                {e.employeeNo}
                              </span>
                              <Badge
                                variant={STATUS_VARIANT[e.status] ?? "neutral"}
                                dot
                                className="h-5 px-1.5 text-[11px]"
                              >
                                {STATUS_LABEL[e.status] ?? e.status}
                              </Badge>
                            </span>
                            <Badge
                              variant="neutral"
                              className="h-5 px-1.5 text-[11px] tabular-nums"
                            >
                              {formatTaxStatus(e.taxStatus)}
                            </Badge>
                          </span>
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell sm:px-2.5 lg:px-3.5">
                      <Badge
                        variant={STATUS_VARIANT[e.status] ?? "neutral"}
                        dot
                      >
                        {STATUS_LABEL[e.status] ?? e.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden md:table-cell md:px-2.5 lg:px-3.5">
                      <Badge variant="neutral" className="tabular-nums">
                        {formatTaxStatus(e.taxStatus)}
                      </Badge>
                    </TableCell>
                    <TableCell className="px-2 text-right text-[13px] font-medium tabular-nums text-foreground sm:px-2.5 sm:text-[13.5px] lg:px-3.5">
                      {showSalary ? formatIDR(e.baseSalary) : "—"}
                    </TableCell>
                    {/* Tanpa margin negatif: cincin fokus tautan Edit (4px)
                        terpotong tepi tabel saat tombol ditarik keluar sel. */}
                    <TableCell className="px-1.5 text-right sm:px-2.5 lg:px-3.5">
                      <Button
                        asChild
                        variant="ghost"
                        size="sm"
                        className="px-2 text-muted-foreground hover:text-foreground sm:px-2.5"
                      >
                        <Link
                          href={`/karyawan/${e.id}/edit`}
                          aria-label={`Edit ${e.name}`}
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                          <span className="hidden sm:inline">Edit</span>
                        </Link>
                      </Button>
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

/**
 * Org-wide HR WhatsApp notification kill-switch; only rendered for admins.
 * The state can already be read from the button label, so no aria-pressed.
 */
async function OrgWaNotifyToggle({ orgId }: { orgId: string }) {
  const enabled = await getOrgWaNotifyEnabled(orgId);
  return (
    <form action={toggleOrgWaNotifyAction}>
      <input
        type="hidden"
        name="waNotifyEnabled"
        value={enabled ? "false" : "true"}
      />
      <Button type="submit" variant="outline" size="sm">
        {enabled ? (
          <Bell
            className="size-3.5 text-status-success-dot"
            aria-hidden="true"
          />
        ) : (
          <BellOff
            className="size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
        )}
        Notifikasi WA HR: {enabled ? "Aktif" : "Nonaktif"}
      </Button>
    </form>
  );
}

function TableSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        {[0, 1, 2].map((i) => (
          <Skeleton
            key={i}
            className={`h-28 w-full rounded-2xl ${i === 2 ? "col-span-2 sm:col-span-1" : ""}`}
          />
        ))}
      </div>
      <Card>
        <CardHeader>
          <Skeleton className="h-5 w-40" />
        </CardHeader>
        <CardContent className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export const instant = false;

export default async function KaryawanPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { role } = await requireOrgRole(ids.userId, ids.orgId, "member");
  const { orgId } = ids;
  const sp = await searchParams;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="SDM & Tim"
        title="Karyawan"
        description="Kelola data karyawan, status kerja, kategori pajak TER, dan gaji pokok."
        actions={
          <>
            {hasRole(role, "admin") && <OrgWaNotifyToggle orgId={orgId} />}
            <Button asChild size="sm">
              <Link href="/karyawan/baru">
                <UserPlus className="size-4" aria-hidden="true" />
                Tambah Karyawan
              </Link>
            </Button>
          </>
        }
      />
      <Suspense fallback={<TableSkeleton />}>
        <EmployeeTable orgId={orgId} showSalary={hasRole(role, "admin")} />
      </Suspense>
      <KaryawanToasts ok={sp.ok} error={sp.error} />
    </div>
  );
}
