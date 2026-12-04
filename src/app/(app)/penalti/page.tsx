import { redirect } from "next/navigation";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { listEmployees } from "@/lib/repos/hrm-repo";
import {
  PENALTY_LIST_LIMIT,
  listPenalties,
  type PenaltyRow,
} from "@/lib/penalty/service";
import { PENALTY_SEVERITY_LABEL } from "@/lib/penalty/validate";
import type { PenaltySeverity } from "@/db/schema";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { IssuePenaltyForm } from "./issue-form";

export const metadata = { title: "Penalti" };

const SEVERITY_VARIANT: Record<
  PenaltySeverity,
  "success" | "warning" | "destructive"
> = {
  ringan: "success",
  sedang: "warning",
  berat: "destructive",
};

function formatWIB(date: Date): string {
  const shifted = new Date(date.getTime() + 7 * 60 * 60_000);
  return shifted.toISOString().replace("T", " ").slice(0, 16) + " WIB";
}

/** Riwayat penalti: tabel, atau keadaan kosong bila belum ada catatan. */
function PenaltyHistory({
  scope,
  rows,
}: {
  scope: "all" | "own";
  rows: PenaltyRow[];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {scope === "own" ? "Riwayat Saya" : "Riwayat Penalti"}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <EmptyState
            icon={ShieldCheck}
            title={
              scope === "own" ? "Catatan bersih" : "Belum ada catatan penalti"
            }
            description={
              scope === "own"
                ? "Tidak ada pelanggaran kebijakan yang tercatat pada akun Anda."
                : "Pelanggaran kebijakan yang dicatat akan tampil pada tabel ini."
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tanggal</TableHead>
                {scope === "all" && <TableHead>Karyawan</TableHead>}
                <TableHead>Tingkat</TableHead>
                <TableHead className="text-right">Poin</TableHead>
                <TableHead>Alasan</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap text-sm">
                    {formatWIB(r.issuedAt)}
                  </TableCell>
                  {scope === "all" && (
                    <TableCell className="font-medium">
                      {r.employeeName}
                      <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                        {r.employeeNo}
                      </span>
                    </TableCell>
                  )}
                  <TableCell>
                    <Badge variant={SEVERITY_VARIANT[r.severity]} dot>
                      {PENALTY_SEVERITY_LABEL[r.severity]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {r.points}
                  </TableCell>
                  <TableCell>
                    {r.reason}
                    {r.note && (
                      <span className="block text-xs text-muted-foreground">
                        {r.note}
                      </span>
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

export const instant = false;

export default async function PenaltiPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { role } = await requireOrgRole(ids.userId, ids.orgId, "member");
  const canIssue = hasRole(role, "admin");

  const [result, employees] = await Promise.all([
    listPenalties(ids.userId, ids.orgId),
    canIssue ? listEmployees(ids.orgId, { limit: 500 }) : Promise.resolve([]),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="SDM & Tim"
        title="Poin Penalti"
        description={
          result.scope === "own"
            ? "Catatan pelanggaran kebijakan Anda — transparan dan terdokumentasi."
            : "Catatan pelanggaran kebijakan seluruh karyawan."
        }
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          label={
            result.scope === "own" ? "Total Poin Anda" : "Total Poin Tercatat"
          }
          value={`${result.totalPoints} poin`}
          sublabel={`Dari ${result.rows.length} catatan${result.truncated ? ` (ditampilkan ${PENALTY_LIST_LIMIT})` : ""}`}
          icon={result.totalPoints > 0 ? ShieldAlert : ShieldCheck}
          tone={result.totalPoints > 0 ? "warning" : "success"}
        />
      </div>
      <PenaltyHistory scope={result.scope} rows={result.rows} />
      {canIssue && (
        <Card>
          <CardHeader>
            <CardTitle>Catat Penalti Baru</CardTitle>
          </CardHeader>
          <CardContent>
            <IssuePenaltyForm
              employees={employees.map((e) => ({
                id: e.id,
                label: `${e.name} (${e.employeeNo})`,
              }))}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
