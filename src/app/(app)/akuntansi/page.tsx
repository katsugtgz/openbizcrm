import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  BookOpen,
  ChevronRight,
  Landmark,
  Scale,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { listAccounts, trialBalanceService } from "@/lib/accounting/service";
import { formatIDR } from "@/lib/money";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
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
import { cn } from "cn";
import { AkuntansiNav } from "./akuntansi-nav";
import { NewAccountDialog } from "./new-account-dialog";

export const metadata = { title: "Akuntansi" };

const TYPE_META: Record<
  string,
  {
    label: string;
    variant: "info" | "orange" | "purple" | "success" | "destructive";
  }
> = {
  asset: { label: "Aset", variant: "info" },
  liability: { label: "Liabilitas", variant: "orange" },
  equity: { label: "Ekuitas", variant: "purple" },
  revenue: { label: "Pendapatan", variant: "success" },
  expense: { label: "Beban", variant: "destructive" },
};

async function AkuntansiOverview({
  orgId,
  userId,
}: {
  orgId: string;
  userId: string;
}) {
  await requireOrgRole(userId, orgId, "member");
  const [accounts, tb] = await Promise.all([
    listAccounts(orgId),
    trialBalanceService(orgId),
  ]);

  const pick = (type: string) =>
    tb.lines.filter((l) => l.type === type).reduce((s, l) => s + l.balance, 0);
  const laba = pick("revenue") - pick("expense");
  const balanceByCode = new Map(tb.lines.map((l) => [l.accountCode, l.balance]));

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard
          label="Total Aset"
          value={formatIDR(pick("asset"))}
          sublabel="Saldo akun tipe aset"
          icon={Landmark}
          tone="brand"
          href="/akuntansi/aset"
        />
        <StatCard
          label="Liabilitas"
          value={formatIDR(pick("liability"))}
          sublabel="Kewajiban lancar & jangka panjang"
          icon={Wallet}
          tone="orange"
          href="/akuntansi/laporan"
        />
        <StatCard
          label="Ekuitas + Laba"
          value={formatIDR(pick("equity") + laba)}
          sublabel="Modal plus laba sejak awal pembukuan"
          icon={Scale}
          tone="purple"
          href="/akuntansi/laporan"
        />
        <StatCard
          label="Laba Bersih"
          value={formatIDR(laba)}
          sublabel="Pendapatan dikurangi beban"
          icon={laba >= 0 ? TrendingUp : TrendingDown}
          tone={laba >= 0 ? "success" : "error"}
          href="/akuntansi/laporan"
        />
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Daftar Akun</CardTitle>
            <CardDescription>
              Daftar kode akun organisasi ({accounts.length} akun).
            </CardDescription>
          </div>
          <NewAccountDialog />
        </CardHeader>
        <CardContent>
          {accounts.length === 0 ? (
            <EmptyState
              icon={BookOpen}
              title="Belum ada akun"
              description="Tambahkan akun pertama (mis. 1-1000 Kas) untuk memulai pembukuan double-entry."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="hidden w-28 sm:table-cell">Kode</TableHead>
                  <TableHead>Nama Akun</TableHead>
                  <TableHead className="hidden w-32 sm:table-cell">Tipe</TableHead>
                  <TableHead className="w-36 text-right sm:w-40">Saldo</TableHead>
                  <TableHead className="hidden w-28 text-right sm:table-cell">
                    Buku Besar
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.map((a) => {
                  const meta = TYPE_META[a.type] ?? {
                    label: a.type,
                    variant: "info" as const,
                  };
                  const balance = balanceByCode.get(a.code) ?? 0;
                  return (
                    <TableRow key={a.id}>
                      <TableCell className="hidden font-mono text-xs font-medium text-muted-foreground tabular-nums sm:table-cell">
                        {a.code}
                      </TableCell>
                      <TableCell className="whitespace-normal font-medium text-foreground sm:whitespace-nowrap">
                        {/* Di layar sempit nama akun adalah satu-satunya tautan;
                            di sm ke atas namanya teks biasa dan tombol "Lihat"
                            tautannya, supaya papan ketik berhenti sekali per
                            baris. */}
                        <Link
                          href={`/akuntansi/buku-besar?account=${a.id}`}
                          className="group inline-flex flex-col gap-1 rounded-xs transition-colors hover:text-brand-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:hidden"
                        >
                          <span className="inline-flex items-center gap-1 group-hover:underline">
                            {a.name}
                            <ChevronRight
                              className="size-3.5 shrink-0 text-muted-foreground/70"
                              aria-hidden="true"
                            />
                          </span>
                          <span className="flex flex-wrap items-center gap-1.5 sm:hidden">
                            <span className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums">
                              {a.code}
                            </span>
                            <Badge
                              variant={meta.variant}
                              dot
                              className="h-5 px-1.5 text-[11px]"
                            >
                              {meta.label}
                            </Badge>
                          </span>
                        </Link>
                        <span className="hidden sm:inline">{a.name}</span>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <Badge variant={meta.variant} dot>
                          {meta.label}
                        </Badge>
                      </TableCell>
                      <TableCell
                        className={cn(
                          "text-right text-[13.5px] tabular-nums",
                          balance === 0
                            ? "text-muted-foreground"
                            : "font-medium text-foreground",
                        )}
                      >
                        {formatIDR(balance)}
                      </TableCell>
                      <TableCell className="hidden text-right sm:table-cell">
                        <Button
                          asChild
                          variant="ghost"
                          size="sm"
                          className="-mr-2 text-muted-foreground hover:text-foreground"
                        >
                          <Link
                            href={`/akuntansi/buku-besar?account=${a.id}`}
                            aria-label={`Lihat buku besar ${a.name}`}
                          >
                            Lihat
                            <ChevronRight
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          </Link>
                        </Button>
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

function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28 w-full rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-72 w-full rounded-2xl" />
    </div>
  );
}

export const instant = false;

export default async function AkuntansiPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids!;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Keuangan"
        title="Akuntansi"
        description="Pembukuan double-entry, jurnal umum, aset tetap, anggaran, dan laporan keuangan."
        actions={
          <Button asChild size="sm">
            <Link href="/akuntansi/jurnal">Catat Jurnal</Link>
          </Button>
        }
      />

      <AkuntansiNav />

      <Suspense fallback={<OverviewSkeleton />}>
        <AkuntansiOverview orgId={orgId} userId={userId} />
      </Suspense>
    </div>
  );
}
