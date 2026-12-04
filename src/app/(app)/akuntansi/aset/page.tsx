import { Suspense } from "react";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { listAssets, monthlyDepreciation } from "@/lib/assets/service";
import { listAccounts } from "@/lib/accounting/service";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { formatIDR } from "@/lib/money";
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
import { PageHeader } from "@/components/page-header";
import { AkuntansiNav } from "../akuntansi-nav";
import { AddAssetDialog } from "./add-asset-dialog";
import { RunDepreciationDialog } from "./run-depreciation-dialog";
import { DisposeAssetButton } from "./dispose-asset-button";

export const metadata = { title: "Aset Tetap" };

async function Assets({ orgId, userId }: { orgId: string; userId: string }) {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const [assets, accounts] = await Promise.all([
    listAssets(orgId),
    listAccounts(orgId),
  ]);
  const accountName = new Map(
    accounts.map((a) => [a.id, `${a.code} ${a.name}`]),
  );
  // Tanggal default dihitung server lalu dikirim sebagai string — klien tidak
  // memanggil new Date() saat render (hindari hydration mismatch).
  const today = jakartaDateISO(new Date());
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>Daftar Aset</CardTitle>
          <CardDescription>
            Penyusutan garis lurus bulanan: floor((perolehan − residu) / umur).
          </CardDescription>
        </div>
        <div className="flex gap-2">
          <RunDepreciationDialog period={today.slice(0, 7)} />
          <AddAssetDialog
            isAdmin={hasRole(role, "admin")}
            expenseAccounts={accounts
              .filter((a) => a.type === "expense")
              .map((a) => ({ id: a.id, code: a.code, name: a.name }))}
            assetAccounts={accounts
              .filter((a) => a.type === "asset")
              .map((a) => ({ id: a.id, code: a.code, name: a.name }))}
            today={today}
          />
        </div>
      </CardHeader>
      <CardContent>
        {assets.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            Belum ada aset tetap.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nama</TableHead>
                <TableHead className="text-right">Perolehan</TableHead>
                <TableHead className="text-right">Bulan</TableHead>
                <TableHead className="text-right">Per Bulan</TableHead>
                <TableHead className="text-right">Tersusut</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Aksi</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {assets.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    <p className="font-medium">{a.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {a.acquiredDate} · beban:{" "}
                      {accountName.get(a.depreciationExpenseAccountId) ?? "?"}
                    </p>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatIDR(a.cost)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.usefulLifeMonths}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatIDR(monthlyDepreciation(a))}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatIDR(a.totalDepreciated)}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={a.status === "active" ? "success" : "neutral"}
                      dot
                    >
                      {a.status === "active" ? "Aktif" : "Dilepas"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {a.status === "active" && (
                      <DisposeAssetButton
                        assetId={a.id}
                        today={today}
                        assetAccounts={accounts
                          .filter((ac) => ac.type === "asset")
                          .map((ac) => ({
                            id: ac.id,
                            code: ac.code,
                            name: ac.name,
                          }))}
                        expenseAccounts={accounts
                          .filter((ac) => ac.type === "expense")
                          .map((ac) => ({
                            id: ac.id,
                            code: ac.code,
                            name: ac.name,
                          }))}
                      />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function AssetsSkeleton() {
  return <Skeleton className="h-72 w-full rounded-2xl" />;
}

export const instant = false;

export default async function AsetPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids!;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Keuangan · Akuntansi"
        title="Aset Tetap"
        description="Penyusutan bulanan posting jurnal otomatis per aset."
      />
      <AkuntansiNav />
      <Suspense fallback={<AssetsSkeleton />}>
        <Assets orgId={orgId} userId={userId} />
      </Suspense>
    </div>
  );
}
