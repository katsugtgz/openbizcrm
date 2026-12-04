import Link from "next/link";
import { notFound } from "next/navigation";
import { MONTHS } from "@/lib/date";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import { PayrollError, getPayslipDetail } from "@/lib/payroll/service";
import { formatIDR } from "@/lib/money";
import { formatTaxStatus } from "@/lib/hrm/tax-status";
import { Button } from "@/components/ui/button";
import { PrintButton } from "./print-button";

function Row({
  label,
  value,
  bold,
}: {
  label: string;
  value: string;
  bold?: boolean;
}) {
  return (
    <div className="flex justify-between py-1.5 border-b border-dashed border-border last:border-0">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className={`text-sm tabular-nums ${bold ? "font-semibold" : ""}`}>
        {value}
      </span>
    </div>
  );
}

export const instant = false;

export default async function PayslipPage({
  params,
}: {
  params: Promise<{ runId: string; employeeId: string }>;
}) {
  const [{ runId, employeeId }, { userId, orgId }] = await Promise.all([
    params,
    requireWorkspaceSession("member"),
  ]);

  let detail;
  try {
    detail = await getPayslipDetail(userId, orgId, runId, employeeId);
  } catch (error) {
    if (error instanceof PayrollError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { run, breakdown: b } = detail;

  return (
    <div className="space-y-4">
      <div className="print:hidden flex items-center justify-between">
        <Button asChild variant="outline" size="sm">
          <Link href={`/penggajian/${runId}`}>Kembali</Link>
        </Button>
        {/* ponytail: print-to-PDF via browser dialog (Ctrl+P) — tanpa lib PDF. */}
        <PrintButton />
      </div>

      <article className="mx-auto max-w-3xl space-y-6 rounded-md border bg-card p-8 print:border-0 print:shadow-none">
        <header className="text-center space-y-1 border-b pb-4">
          <h1 className="text-lg font-bold tracking-wide">SLIP GAJI</h1>
          <p className="text-sm text-muted-foreground">
            Periode: {MONTHS[run.month - 1]} {run.year}
          </p>
        </header>

        <section className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm">
          <span className="text-muted-foreground">Nama</span>
          <span className="font-medium">{b.name}</span>
          <span className="text-muted-foreground">Status Pajak</span>
          <span>{formatTaxStatus(b.taxStatus)}</span>
          <span className="text-muted-foreground">Hari Izin Tak Dibayar</span>
          <span>{b.unpaidLeaveDays} hari</span>
        </section>

        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide">
            Pendapatan
          </h2>
          <Row label="Gaji Pokok (prorasi)" value={formatIDR(b.proratedBase)} />
          <Row label="Lembur" value={formatIDR(b.overtime)} />
          <Row label="THR" value={formatIDR(b.thr)} />
          <Row label="Total Bruto" value={formatIDR(b.gross)} bold />
        </section>

        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide">
            Potongan
          </h2>
          <Row label="PPh 21 (TER bulanan)" value={formatIDR(b.taxMonthly)} />
          <Row label="PPh 21 THR (TER harian)" value={formatIDR(b.taxThr)} />
          <Row
            label="BPJS Kesehatan (1%)"
            value={formatIDR(b.bpjs.kesehatanEmployee)}
          />
          <Row label="BPJS JHT (2%)" value={formatIDR(b.bpjs.jhtEmployee)} />
          <Row label="BPJS JP (1%)" value={formatIDR(b.bpjs.jpEmployee)} />
          <Row label="Total Potongan" value={formatIDR(b.deductions)} bold />
        </section>

        <section className="border-t-2 pt-3">
          <Row label="Diterima (Net)" value={formatIDR(b.net)} bold />
        </section>
      </article>
    </div>
  );
}
