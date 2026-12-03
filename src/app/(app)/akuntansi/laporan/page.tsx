import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { financialReports } from "@/lib/accounting/service";
import { formatIDR, formatIDRTotal } from "@/lib/money";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { PageHeader } from "@/components/page-header";
import { AkuntansiNav } from "../akuntansi-nav";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";

export const metadata = { title: "Laporan Keuangan" };

/** Filter periode Laba Rugi — "YYYY-MM" kosong = kumulatif semua posted. */
function periodFromRaw(raw: string | undefined): string | undefined {
  if (!raw || !/^\d{4}-\d{2}$/.test(raw)) return undefined;
  const month = Number(raw.slice(5));
  return month >= 1 && month <= 12 ? raw : undefined;
}

function ReportTable({
  rows,
  totalLabel,
  total,
}: {
  rows: {
    account: { id: string; code: string; name: string };
    balance: number;
  }[];
  totalLabel: string;
  total: number;
}) {
  if (rows.length === 0) {
    return (
      <p className="py-4 text-center text-sm text-muted-foreground">
        Belum ada data posted.
      </p>
    );
  }
  return (
    <>
      <Table>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.account.id}>
              <TableCell>
                <span className="font-mono text-xs">{r.account.code}</span>{" "}
                {r.account.name}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatIDR(r.balance)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="flex justify-between border-t px-3 pt-2 text-sm font-medium tabular-nums">
        <span>{totalLabel}</span>
        <span>{formatIDRTotal(total)}</span>
      </p>
    </>
  );
}

async function Reports({
  orgId,
  userId,
  period,
}: {
  orgId: string;
  userId: string;
  period?: string;
}) {
  await requireOrgRole(userId, orgId, "member");
  // Satu snapshot trial balance untuk kedua panel (cubic pr8 laporan:67);
  // period memfilter Laba Rugi saja — neraca tetap kumulatif.
  const { income, balance: bs } = await financialReports(orgId, period);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Laba Rugi</CardTitle>
          <CardDescription>
            {period
              ? `Pendapatan vs beban bulan ${period} (posted).`
              : "Pendapatan vs beban kumulatif semua jurnal posted."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">
              Pendapatan
            </p>
            <ReportTable
              rows={income.revenue}
              totalLabel="Total pendapatan"
              total={income.revenue.reduce((s, r) => s + r.balance, 0)}
            />
          </div>
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">
              Beban
            </p>
            <ReportTable
              rows={income.expense}
              totalLabel="Total beban"
              total={income.expense.reduce((s, r) => s + r.balance, 0)}
            />
          </div>
          <p className="flex justify-between rounded-md bg-muted p-3 text-sm font-semibold tabular-nums">
            <span>Laba bersih</span>
            <span>{formatIDRTotal(income.netIncome)}</span>
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Neraca</CardTitle>
          <CardDescription>
            Aset = liabilitas + ekuitas + laba ditahan (kumulatif).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">
              Aset
            </p>
            <ReportTable
              rows={bs.asset}
              totalLabel="Total aset"
              total={bs.asset.reduce((s, r) => s + r.balance, 0)}
            />
          </div>
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">
              Liabilitas
            </p>
            <ReportTable
              rows={bs.liability}
              totalLabel="Total liabilitas"
              total={bs.liability.reduce((s, r) => s + r.balance, 0)}
            />
          </div>
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">
              Ekuitas
            </p>
            <ReportTable
              rows={bs.equity}
              totalLabel="Total ekuitas"
              total={bs.equity.reduce((s, r) => s + r.balance, 0)}
            />
          </div>
          <p className="flex justify-between rounded-md bg-muted p-3 text-sm tabular-nums">
            <span>Laba ditahan</span>
            <span>{formatIDR(bs.retainedEarnings)}</span>
          </p>
          <p
            className={
              bs.balanced
                ? "text-xs text-muted-foreground"
                : "text-xs font-medium text-destructive"
            }
          >
            {bs.balanced
              ? "Neraca seimbang."
              : "Neraca TIDAK seimbang — periksa entri jurnal."}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function ReportsSkeleton() {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Skeleton className="h-96 w-full rounded-2xl" />
      <Skeleton className="h-96 w-full rounded-2xl" />
    </div>
  );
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

export default async function LaporanPage({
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
  const period = periodFromRaw(params.period);
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const thisYear = String(now.getFullYear());

  const pill = (active: boolean) =>
    active
      ? "inline-flex min-h-9 items-center rounded-full border border-primary bg-primary px-3 py-1 text-xs font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background sm:min-h-0"
      : "inline-flex min-h-9 items-center rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background sm:min-h-0";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Keuangan · Akuntansi"
        title="Laporan Keuangan"
        description="Laba rugi dan neraca otomatis dari jurnal posted."
      />
      <AkuntansiNav />
      {/* Filter periode Laba Rugi: bulan berjalan default, link kumulatif. */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Periode
        </span>
        <Link
          href={`/akuntansi/laporan?period=${thisMonth}`}
          aria-current={period === thisMonth ? "true" : undefined}
          className={pill(period === thisMonth)}
        >
          Bulan ini ({thisMonth})
        </Link>
        {MONTHS.map((m) => (
          <Link
            key={m}
            href={`/akuntansi/laporan?period=${thisYear}-${m}`}
            aria-current={
              period === `${thisYear}-${m}` && period !== thisMonth
                ? "true"
                : undefined
            }
            className={pill(period === `${thisYear}-${m}`)}
          >
            {m}
          </Link>
        ))}
        <Link
          href="/akuntansi/laporan"
          aria-current={!period ? "true" : undefined}
          className={pill(!period)}
        >
          Semua (kumulatif)
        </Link>
      </div>
      <Suspense fallback={<ReportsSkeleton />}>
        <Reports orgId={orgId} userId={userId} period={period} />
      </Suspense>
    </div>
  );
}
