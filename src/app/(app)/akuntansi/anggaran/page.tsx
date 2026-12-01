import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PiggyBank } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { actualVsBudget, type BudgetVsActual } from "@/lib/budget/service";
import { formatIDR } from "@/lib/money";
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
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { AkuntansiNav } from "../akuntansi-nav";
import { SetBudgetDialog } from "./set-budget-dialog";

export const metadata = { title: "Anggaran" };

/** Filter periode — "YYYY-MM"; input lain jatuh ke bulan berjalan. */
function periodFromRaw(raw: string | undefined): string | undefined {
  if (!raw || !/^\d{4}-\d{2}$/.test(raw)) return undefined;
  const month = Number(raw.slice(5));
  return month >= 1 && month <= 12 ? raw : undefined;
}

/** Persentase aktual terhadap anggaran; null = tanpa anggaran (atau 0). */
function realization(row: BudgetVsActual): number | null {
  return row.budget ? Math.round((row.actual / row.budget) * 1000) / 10 : null;
}

function pctText(pct: number): string {
  return `${pct.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;
}

async function BudgetTable({
  orgId,
  userId,
  period,
}: {
  orgId: string;
  userId: string;
  period: string;
}) {
  const { role } = await requireOrgRole(userId, orgId, "member");
  // Satu baris per akun beban: anggaran (null = belum diatur) vs aktual
  // jurnal posted pada bulan kalender period.
  const rows = (await actualVsBudget(orgId, period)).sort((a, b) =>
    a.account.code.localeCompare(b.account.code),
  );
  const over = (row: BudgetVsActual) =>
    row.budget !== null && row.actual > row.budget;
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>Anggaran vs Aktual</CardTitle>
          <CardDescription>
            Anggaran per akun beban dibanding jurnal posted bulan {period}.
          </CardDescription>
        </div>
        <SetBudgetDialog
          isAdmin={hasRole(role, "admin")}
          expenseAccounts={rows.map((r) => ({
            id: r.account.id,
            code: r.account.code,
            name: r.account.name,
          }))}
          period={period}
        />
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <EmptyState
            icon={PiggyBank}
            title="Belum ada akun beban"
            description="Tambahkan akun beban di Daftar Akun untuk menetapkan target anggaran bulanan."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Akun</TableHead>
                <TableHead className="text-right">Anggaran</TableHead>
                <TableHead className="text-right">Aktual</TableHead>
                <TableHead className="text-right">Sisa/Selisih</TableHead>
                <TableHead className="text-right">Realisasi %</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const pct = realization(r);
                return (
                  <TableRow key={r.account.id}>
                    <TableCell>
                      <span className="font-mono text-xs">
                        {r.account.code}
                      </span>{" "}
                      {r.account.name}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.budget === null ? "—" : formatIDR(r.budget)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatIDR(r.actual)}
                    </TableCell>
                    <TableCell
                      className={
                        over(r)
                          ? "text-right tabular-nums text-destructive"
                          : "text-right tabular-nums"
                      }
                    >
                      {r.budget === null ? "—" : formatIDR(r.budget - r.actual)}
                    </TableCell>
                    <TableCell
                      className={
                        over(r)
                          ? "text-right tabular-nums text-destructive"
                          : "text-right tabular-nums"
                      }
                    >
                      {pct === null ? "—" : pctText(pct)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function TableSkeleton() {
  return <Skeleton className="h-72 w-full rounded-2xl" />;
}

const MONTHS = [
  "01",
  "02",
  "03",
  "04",
  "05",
  "06",
  "07",
  "08",
  "09",
  "10",
  "11",
  "12",
];

export const instant = false;

export default async function AnggaranPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids!;
  const params = await searchParams;
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const thisYear = String(now.getFullYear());
  const period = periodFromRaw(params.period) ?? thisMonth;
  // Anggaran selalu per bulan — tidak ada mode kumulatif seperti laporan.
  const linkClass = (active: boolean) =>
    active
      ? "inline-flex min-h-9 items-center rounded-full border border-primary bg-primary px-3 py-1 text-xs font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background sm:min-h-0"
      : "inline-flex min-h-9 items-center rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background sm:min-h-0";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Keuangan · Akuntansi"
        title="Anggaran"
        description="Anggaran vs aktual per akun beban, satu bulan kalender."
      />
      <AkuntansiNav />
      {/* Filter bulan: pola yang sama dengan /akuntansi/laporan. */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Periode
        </span>
        <Link
          href={`/akuntansi/anggaran?period=${thisMonth}`}
          aria-current={period === thisMonth ? "true" : undefined}
          className={linkClass(period === thisMonth)}
        >
          Bulan ini ({thisMonth})
        </Link>
        {MONTHS.map((m) => (
          <Link
            key={m}
            href={`/akuntansi/anggaran?period=${thisYear}-${m}`}
            aria-current={
              period === `${thisYear}-${m}` && period !== thisMonth
                ? "true"
                : undefined
            }
            className={linkClass(period === `${thisYear}-${m}`)}
          >
            {m}
          </Link>
        ))}
      </div>
      <Suspense fallback={<TableSkeleton />}>
        <BudgetTable orgId={orgId} userId={userId} period={period} />
      </Suspense>
    </div>
  );
}
