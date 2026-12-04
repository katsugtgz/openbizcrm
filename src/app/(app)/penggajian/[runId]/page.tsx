import Link from "next/link";
import { notFound } from "next/navigation";
import { MONTHS } from "@/lib/date";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import {
  PayrollError,
  getRun,
  listPayslipsForViewer,
} from "@/lib/payroll/service";
import { formatIDR } from "@/lib/money";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const instant = false;

export default async function RunDetailPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  const [{ runId }, { userId, orgId }] = await Promise.all([
    params,
    requireWorkspaceSession("member"),
  ]);

  let run;
  let visible;
  try {
    [run, visible] = await Promise.all([
      getRun(userId, orgId, runId),
      listPayslipsForViewer(userId, orgId, runId),
    ]);
  } catch (error) {
    if (error instanceof PayrollError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">
          Payroll {MONTHS[run.month - 1]} {run.year}
        </h1>
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/penggajian">Kembali</Link>
          </Button>
          <Button asChild size="sm">
            <a href={`/api/penggajian/${run.id}/export.csv`}>Unduh CSV Bank</a>
          </Button>
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Tidak ada slip gaji untuk run ini.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Karyawan</TableHead>
              <TableHead className="text-right">Gaji Pokok</TableHead>
              <TableHead className="text-right">Lembur</TableHead>
              <TableHead className="text-right">THR</TableHead>
              <TableHead className="text-right">Potongan</TableHead>
              <TableHead className="text-right">Diterima</TableHead>
              <TableHead className="text-right">Slip</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((s) => (
              <TableRow key={s.employeeId}>
                <TableCell>{s.name}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatIDR(s.proratedBase)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatIDR(s.overtime)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatIDR(s.thr)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatIDR(s.deductions)}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {formatIDR(s.net)}
                </TableCell>
                <TableCell className="text-right">
                  <Link
                    className="text-sm underline"
                    href={`/penggajian/${run.id}/payslip/${s.employeeId}`}
                  >
                    Slip Gaji
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
