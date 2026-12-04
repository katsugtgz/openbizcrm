import { Suspense } from "react";
import { jakartaDateISO } from "@/lib/date";
import { hasRole } from "@/lib/org-scope";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import { listAccounts, listJournalEntries } from "@/lib/accounting/service";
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
import { NewEntryDialog } from "../new-entry-dialog";
import { PostEntryButton } from "./post-entry-button";
import { ClosePeriodDialog } from "./close-period-dialog";

export const metadata = { title: "Jurnal" };

async function Entries({ orgId }: { orgId: string }) {
  const [entries, accounts] = await Promise.all([
    listJournalEntries(orgId),
    listAccounts(orgId),
  ]);
  const accountName = new Map(
    accounts.map((a) => [a.id, `${a.code} ${a.name}`]),
  );
  if (entries.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        Belum ada entri jurnal.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {entries.map(({ entry: e, lines: entryLines }) => (
        <Card key={e.id}>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
            <div>
              <CardTitle className="text-sm font-medium">
                #{String(e.entryNumber).padStart(3, "0")} · {e.date}
              </CardTitle>
              <CardDescription>
                {e.description ?? "(tanpa keterangan)"}
                {e.paymentMethod ? ` · ${e.paymentMethod}` : ""}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge
                variant={e.status === "posted" ? "success" : "neutral"}
                dot
              >
                {e.status === "posted" ? "Diposting" : "Draf"}
              </Badge>
              {e.status === "draft" && <PostEntryButton entryId={e.id} />}
            </div>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Akun</TableHead>
                  <TableHead className="text-right">Debit</TableHead>
                  <TableHead className="text-right">Kredit</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entryLines.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell className="text-xs">
                      {accountName.get(l.accountId) ?? l.accountId}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {l.debit ? formatIDR(l.debit) : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {l.credit ? formatIDR(l.credit) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function EntriesSkeleton() {
  return <Skeleton className="h-72 w-full rounded-2xl" />;
}

export const instant = false;

export default async function JurnalPage() {
  const { orgId, role } = await requireWorkspaceSession("member");
  const isAdmin = hasRole(role, "admin");

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Keuangan · Akuntansi"
        title="Jurnal"
        description="Entri double-entry: draf dulu, posting untuk efek saldo."
        actions={
          <>
            {isAdmin && <ClosePeriodDialog />}
            <Suspense fallback={null}>
              <NewEntryGate orgId={orgId} />
            </Suspense>
          </>
        }
      />
      <AkuntansiNav />
      <Suspense fallback={<EntriesSkeleton />}>
        <Entries orgId={orgId} />
      </Suspense>
    </div>
  );
}

async function NewEntryGate({ orgId }: { orgId: string }) {
  const accounts = await listAccounts(orgId);
  const today = jakartaDateISO(new Date());
  return (
    <NewEntryDialog
      accounts={accounts.map((a) => ({
        id: a.id,
        code: a.code,
        name: a.name,
      }))}
      defaultDate={today}
    />
  );
}
