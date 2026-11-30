import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CheckCircle2, Clock3, Receipt } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { listInvoices } from "@/lib/invoicing/service";
import { listCompanies } from "@/lib/repos/crm-repo";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { formatIDR } from "@/lib/money";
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
import { NewInvoiceDialog } from "./new-invoice-dialog";

export const metadata = { title: "Faktur" };

const STATUS_META: Record<
  string,
  {
    label: string;
    variant: "neutral" | "info" | "success" | "destructive" | "outline";
  }
> = {
  draft: { label: "Draf", variant: "neutral" },
  sent: { label: "Terkirim", variant: "info" },
  paid: { label: "Lunas", variant: "success" },
  overdue: { label: "Jatuh Tempo", variant: "destructive" },
  cancelled: { label: "Batal", variant: "outline" },
};

async function InvoiceTable({
  orgId,
  userId,
}: {
  orgId: string;
  userId: string;
}) {
  await requireOrgRole(userId, orgId, "member");
  const [invoices, companies] = await Promise.all([
    listInvoices(orgId),
    listCompanies(orgId),
  ]);
  const companyName = new Map(companies.map((c) => [c.id, c.name]));

  const totalBilled = invoices
    .filter((i) => i.status !== "cancelled")
    .reduce((sum, i) => sum + i.total, 0);
  const totalPaid = invoices.reduce((sum, i) => sum + i.paidAmount, 0);
  const outstanding = Math.max(0, totalBilled - totalPaid);

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1">
        <StatCard
          label="Total Tagihan"
          value={formatIDR(totalBilled)}
          sublabel={`${invoices.length} faktur tercatat`}
          icon={Receipt}
          tone="brand"
        />
        <StatCard
          label="Sudah Dibayar"
          value={formatIDR(totalPaid)}
          sublabel="Pembayaran diterima"
          icon={CheckCircle2}
          tone="success"
        />
        <StatCard
          label="Belum Lunas"
          value={formatIDR(outstanding)}
          sublabel="Piutang usaha berjalan"
          icon={Clock3}
          tone={outstanding > 0 ? "warning" : "neutral"}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Daftar Faktur</CardTitle>
          <CardDescription>
            100 faktur terbaru · draf belum berdampak jurnal; kirim untuk
            posting AR.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {invoices.length === 0 ? (
            <EmptyState
              icon={Receipt}
              title="Belum ada faktur"
              description="Buat faktur penjualan pertama Anda untuk mencatat piutang dan pembayaran klien."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="px-2.5 sm:px-3.5">Nomor</TableHead>
                  <TableHead className="hidden sm:table-cell">
                    Perusahaan
                  </TableHead>
                  <TableHead className="hidden md:table-cell">
                    Jatuh Tempo
                  </TableHead>
                  <TableHead className="px-2.5 text-right sm:px-3.5">
                    Total
                  </TableHead>
                  <TableHead className="hidden text-right md:table-cell">
                    Dibayar
                  </TableHead>
                  <TableHead className="px-2.5 sm:px-3.5">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.map((inv) => {
                  const s = STATUS_META[inv.status] ?? {
                    label: inv.status,
                    variant: "outline" as const,
                  };
                  return (
                    <TableRow key={inv.id}>
                      <TableCell className="px-2.5 whitespace-normal sm:px-3.5 md:whitespace-nowrap">
                        <Link
                          href={`/faktur/${inv.id}`}
                          className="group inline-flex flex-col gap-0.5 rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:block"
                        >
                          <span className="font-mono text-xs font-medium text-foreground underline-offset-4 group-hover:text-brand-text group-hover:underline">
                            {inv.invoiceNumber}
                          </span>
                          <span className="flex flex-col gap-0.5 text-xs text-muted-foreground md:hidden">
                            <span className="sm:hidden">
                              {companyName.get(inv.companyId) ?? "—"}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums">
                              JT {inv.dueDate}
                            </span>
                          </span>
                        </Link>
                      </TableCell>
                      <TableCell className="hidden font-medium text-foreground sm:table-cell">
                        {companyName.get(inv.companyId) ?? "—"}
                      </TableCell>
                      <TableCell className="hidden font-mono text-xs text-muted-foreground tabular-nums md:table-cell">
                        {inv.dueDate}
                      </TableCell>
                      <TableCell className="px-2.5 text-right text-[13px] font-medium tabular-nums text-foreground sm:px-3.5 sm:text-[13.5px]">
                        <span>{formatIDR(inv.total)}</span>
                        <span className="block text-[11px] font-normal text-muted-foreground md:hidden">
                          Dibayar {formatIDR(inv.paidAmount)}
                        </span>
                      </TableCell>
                      <TableCell className="hidden text-right text-[13.5px] text-muted-foreground tabular-nums md:table-cell">
                        {formatIDR(inv.paidAmount)}
                      </TableCell>
                      <TableCell className="px-2.5 sm:px-3.5">
                        <Badge variant={s.variant} dot>
                          {s.label}
                        </Badge>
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

function TableSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28 w-full rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-64 w-full rounded-2xl" />
    </div>
  );
}

export const instant = false;

export default async function FakturPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids!;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Operasi & Penjualan"
        title="Faktur"
        description="Invoice penjualan dengan posting jurnal piutang usaha (AR) otomatis."
        actions={
          <Suspense fallback={null}>
            <NewInvoiceGate orgId={orgId} userId={userId} />
          </Suspense>
        }
      />
      <Suspense fallback={<TableSkeleton />}>
        <InvoiceTable orgId={orgId} userId={userId} />
      </Suspense>
    </div>
  );
}

async function NewInvoiceGate({
  orgId,
  userId,
}: {
  orgId: string;
  userId: string;
}) {
  await requireOrgRole(userId, orgId, "member");
  const companies = await listCompanies(orgId);
  const today = jakartaDateISO(new Date());
  return (
    <NewInvoiceDialog
      companies={companies.map((c) => ({ id: c.id, name: c.name }))}
      today={today}
    />
  );
}
