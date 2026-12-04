import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { ArrowRight, Wallet } from "lucide-react";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { payrollRuns } from "@/db/schema";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { RunPayrollDialog } from "./run-dialog";
import { PayrollToasts } from "./toasts";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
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

export const metadata = { title: "Penggajian" };

const MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

async function RunsTable({ orgId }: { orgId: string }) {
  const runs = await db
    .select()
    .from(payrollRuns)
    .where(eq(payrollRuns.orgId, orgId))
    .orderBy(desc(payrollRuns.year), desc(payrollRuns.month));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Riwayat Payroll</CardTitle>
        <CardDescription>
          Daftar periode penggajian beserta slip gaji dan status finalisasi.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {runs.length === 0 ? (
          <EmptyState
            icon={Wallet}
            title="Belum ada payroll"
            description="Jalankan payroll pertama Anda lewat tombol di kanan atas."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Periode</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Aksi</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.map((run) => (
                <TableRow key={run.id}>
                  <TableCell className="font-medium text-foreground">
                    {MONTHS[run.month - 1]} {run.year}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={run.status === "final" ? "success" : "warning"}
                      dot
                    >
                      {run.status === "final" ? "Final" : "Draf"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button asChild variant="outline" size="sm">
                      <Link href={`/penggajian/${run.id}`}>
                        Detail
                        <ArrowRight className="size-3.5" aria-hidden="true" />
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
  );
}

function RunsSkeleton() {
  return (
    <Card>
      <CardHeader>
        <Skeleton className="h-5 w-40" />
      </CardHeader>
      <CardContent className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-11 w-full" />
        ))}
      </CardContent>
    </Card>
  );
}

export const instant = false;

export default async function PenggajianPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids;
  await requireOrgRole(userId, orgId, "member");
  const sp = await searchParams;
  // Stempel waktu default untuk dialog payroll dihitung server lalu dikirim
  // sebagai angka — klien tidak memanggil new Date() saat render.
  const now = new Date().getTime();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="SDM & Tim"
        title="Penggajian"
        description="Jalankan payroll bulanan. THR otomatis disertakan untuk periode Desember, proporsional masa kerja (Perpres 20/2018)."
        actions={<RunPayrollDialog now={now} />}
      />

      <Suspense fallback={<RunsSkeleton />}>
        <RunsTable orgId={orgId} />
      </Suspense>

      <PayrollToasts ok={sp.ok} error={sp.error} />
    </div>
  );
}
