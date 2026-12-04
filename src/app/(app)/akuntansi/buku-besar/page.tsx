import { Suspense } from "react";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { listAccounts, listLedger } from "@/lib/accounting/service";
import { formatIDR } from "@/lib/money";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const metadata = { title: "Buku Besar" };

async function Ledger({
  orgId,
  userId,
  accountId,
}: {
  orgId: string;
  userId: string;
  accountId?: string;
}) {
  await requireOrgRole(userId, orgId, "member");
  const accounts = await listAccounts(orgId);
  const account = accountId
    ? accounts.find((a) => a.id === accountId)
    : accounts[0];

  if (!account) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        Belum ada akun. Buat akun di menu Akuntansi terlebih dahulu.
      </p>
    );
  }
  const entries = await listLedger(orgId, account.id);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <span className="font-mono text-sm">{account.code}</span>{" "}
          {account.name}
        </CardTitle>
        <CardDescription>
          {entries.length} transaksi posted · saldo berjalan.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {entries.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            Belum ada baris posted pada akun ini.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tanggal</TableHead>
                <TableHead>Keterangan</TableHead>
                <TableHead className="text-right">Debit</TableHead>
                <TableHead className="text-right">Kredit</TableHead>
                <TableHead className="text-right">Saldo</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((row) => (
                <TableRow key={row.entry.id}>
                  <TableCell className="whitespace-nowrap text-xs">
                    {row.entry.date}
                  </TableCell>
                  <TableCell className="text-xs">
                    {row.entry.description ?? "-"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.debit ? formatIDR(row.debit) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.credit ? formatIDR(row.credit) : "—"}
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {formatIDR(row.runningBalance)}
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

function LedgerSkeleton() {
  return <Skeleton className="h-72 w-full rounded-2xl" />;
}

export const instant = false;

export default async function BukuBesarPage({
  searchParams,
}: {
  searchParams: Promise<{ account?: string }>;
}) {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids!;
  const sp = await searchParams;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Keuangan · Akuntansi"
        title="Buku Besar"
        description="Riwayat transaksi posted per akun dengan saldo berjalan."
      />
      <AkuntansiNav />
      <Suspense fallback={<LedgerSkeleton />}>
        <Ledger orgId={orgId} userId={userId} accountId={sp.account} />
      </Suspense>
    </div>
  );
}
