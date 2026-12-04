import { Suspense } from "react";
import { redirect } from "next/navigation";
import { CheckCircle2, Clock3, UtensilsCrossed } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { formatIDR, formatIDRTotal } from "@/lib/money";
import { listEmployees } from "@/lib/repos/hrm-repo";
import { listMembers } from "@/lib/repos/member-repo";
import { listCanteenClaims, listCanteenMenus } from "@/lib/hrm/canteen-service";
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
  CanteenApprovalButtons,
  CreateMenuDialog,
  CustomClaimDialog,
  MenuAvailabilityButton,
  QuickClaimButton,
} from "./kantin-client";

export const metadata = { title: "Kantin" };
export const instant = false;

const STATUS_META: Record<
  string,
  { label: string; variant: "warning" | "success" | "destructive" }
> = {
  pending: { label: "Menunggu", variant: "warning" },
  approved: { label: "Disetujui", variant: "success" },
  rejected: { label: "Ditolak", variant: "destructive" },
};

async function KantinSection({
  userId,
  orgId,
  isAdmin,
}: {
  userId: string;
  orgId: string;
  isAdmin: boolean;
}) {
  const todayISO = jakartaDateISO(new Date());
  const [menus, claims, members, employees] = await Promise.all([
    listCanteenMenus(userId, orgId),
    listCanteenClaims(userId, orgId),
    listMembers(userId, orgId),
    isAdmin ? listEmployees(orgId, { limit: 500 }) : Promise.resolve([]),
  ]);

  const approvers = members
    .filter((m) => hasRole(m.membership.role, "admin") && m.user.id !== userId)
    .map((m) => ({
      id: m.user.id,
      label: `${m.user.name ?? m.user.email} (${m.membership.role})`,
    }));

  const availableMenus = menus.filter((m) => m.isAvailable).length;
  const pendingClaims = claims.filter((c) => c.status === "pending").length;
  const approvedSum = claims
    .filter((c) => c.status === "approved")
    .reduce((s, c) => s + c.amount, 0);

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          label="Menu Tersedia"
          value={availableMenus}
          sublabel={`Dari ${menus.length} total menu terdaftar`}
          icon={UtensilsCrossed}
          tone="brand"
        />
        <StatCard
          label="Klaim Menunggu"
          value={pendingClaims}
          sublabel="Menunggu persetujuan admin"
          icon={Clock3}
          tone="warning"
        />
        <StatCard
          label="Total Subsidi Disetujui"
          value={formatIDRTotal(approvedSum)}
          sublabel="Akumulasi klaim makan disetujui"
          icon={CheckCircle2}
          tone="success"
        />
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base">Menu Kantin Harian</CardTitle>
            <CardDescription>
              Klik &ldquo;Klaim Makan&rdquo; untuk mengajukan jatah makan hari
              ini ({todayISO}).
            </CardDescription>
          </div>
          <CustomClaimDialog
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
          {menus.length === 0 ? (
            <EmptyState
              icon={UtensilsCrossed}
              title="Belum ada menu kantin"
              description={
                isAdmin
                  ? "Tambahkan menu kantin harian agar karyawan bisa langsung mengklaim."
                  : "Anda masih dapat mengajukan klaim makan manual melalui tombol di atas."
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {menus.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-2xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-medium text-foreground">{m.name}</h3>
                      <Badge variant={m.isAvailable ? "success" : "neutral"}>
                        {m.isAvailable ? "Tersedia" : "Habis"}
                      </Badge>
                    </div>
                    <p className="text-sm font-semibold text-brand-text tabular-nums">
                      {m.price === 0 ? "Gratis / Subsidi" : formatIDR(m.price)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <QuickClaimButton
                      menuId={m.id}
                      menuName={m.name}
                      todayISO={todayISO}
                      approverId={approvers[0]?.id ?? null}
                      disabled={!m.isAvailable}
                    />
                    {isAdmin && (
                      <MenuAvailabilityButton
                        menuId={m.id}
                        isAvailable={m.isAvailable}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Riwayat Klaim Makan</CardTitle>
        </CardHeader>
        <CardContent>
          {claims.length === 0 ? (
            <EmptyState
              icon={UtensilsCrossed}
              title="Belum ada klaim makan"
              description="Riwayat klaim makan Anda atau karyawan akan tampil di sini."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tanggal</TableHead>
                  <TableHead>Karyawan</TableHead>
                  <TableHead>Menu / Item</TableHead>
                  <TableHead className="text-right">Nominal</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {claims.map((c) => {
                  const meta = STATUS_META[c.status] ?? {
                    label: c.status,
                    variant: "neutral" as const,
                  };
                  return (
                    <TableRow key={c.id}>
                      <TableCell className="tabular-nums">
                        {c.claimDate}
                      </TableCell>
                      <TableCell className="font-medium">
                        {c.employeeName}
                        <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                          {c.employeeNo}
                        </span>
                      </TableCell>
                      <TableCell>{c.itemName}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {formatIDR(c.amount)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={meta.variant} dot>
                          {meta.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        {isAdmin &&
                        c.status === "pending" &&
                        c.currentApproverId === userId ? (
                          <CanteenApprovalButtons claimId={c.id} />
                        ) : (
                          "—"
                        )}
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

function KantinSkeleton() {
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

export default async function KantinPage() {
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
        title="Kantin"
        description="Lihat menu harian kantin perusahaan, ajukan klaim makan cepat, dan kelola persetujuan."
        actions={isAdmin ? <CreateMenuDialog /> : undefined}
      />
      <Suspense fallback={<KantinSkeleton />}>
        <KantinSection
          userId={ids.userId}
          orgId={ids.orgId}
          isAdmin={isAdmin}
        />
      </Suspense>
    </div>
  );
}
