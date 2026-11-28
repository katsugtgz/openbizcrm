import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { listEmployees } from "@/lib/repos/hrm-repo";
import { PENALTY_LIST_LIMIT, listPenalties } from "@/lib/penalty/service";
import { PENALTY_SEVERITY_LABEL } from "@/lib/penalty/validate";
import type { PenaltySeverity } from "@/db/schema";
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

const SEVERITY_BADGE: Record<PenaltySeverity, string> = {
  ringan: "bg-green-100 text-green-800",
  sedang: "bg-amber-100 text-amber-800",
  berat: "bg-red-100 text-red-800",
};

function formatWIB(date: Date): string {
  const shifted = new Date(date.getTime() + 7 * 60 * 60_000);
  return shifted.toISOString().replace("T", " ").slice(0, 16) + " WIB";
}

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
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Poin Penalti</h1>
        <p className="text-sm text-muted-foreground">
          {result.scope === "own"
            ? "Catatan pelanggaran kebijakan Anda — transparan dan terdokumentasi."
            : "Catatan pelanggaran kebijakan seluruh karyawan."}
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>
            {result.scope === "own" ? "Total Poin Anda" : "Total Poin Tercatat"}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-3xl font-bold tabular-nums">
            {result.totalPoints}
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              poin dari {result.rows.length} catatan
              {result.truncated ? ` (ditampilkan ${PENALTY_LIST_LIMIT})` : ""}
            </span>
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            {result.scope === "own" ? "Riwayat Saya" : "Riwayat Penalti"}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {result.rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {result.scope === "own"
                ? "Bersih — tidak ada catatan penalti."
                : "Belum ada catatan penalti."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tanggal</TableHead>
                  {result.scope === "all" && <TableHead>Karyawan</TableHead>}
                  <TableHead>Tingkat</TableHead>
                  <TableHead className="text-right">Poin</TableHead>
                  <TableHead>Alasan</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap text-sm">
                      {formatWIB(r.issuedAt)}
                    </TableCell>
                    {result.scope === "all" && (
                      <TableCell className="font-medium">
                        {r.employeeName}
                        <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                          {r.employeeNo}
                        </span>
                      </TableCell>
                    )}
                    <TableCell>
                      <Badge className={SEVERITY_BADGE[r.severity]}>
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
