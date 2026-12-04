import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { isUuid } from "@/app/api/_lib/guards";
import { getEmployee, type Employee } from "@/lib/repos/hrm-repo";
import { formatIDR } from "@/lib/money";
import { formatTaxStatus } from "@/lib/hrm/tax-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const STATUS_LABEL: Record<string, string> = {
  active: "Aktif",
  resigned: "Resign",
  suspended: "Ditangguhkan",
};

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-dashed py-2 text-sm last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium">{value}</span>
    </div>
  );
}

/** Kartu Data Karyawan; gaji + rekening hanya bila canViewPay. */
function EmployeeDataCard({
  employee,
  canViewPay,
}: {
  employee: Employee;
  canViewPay: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Data Karyawan</CardTitle>
      </CardHeader>
      <CardContent>
        <Row label="No. Karyawan" value={employee.employeeNo} />
        <Row
          label="Status Pajak (TER)"
          value={formatTaxStatus(employee.taxStatus)}
        />
        <Row
          label="Gaji Pokok"
          value={canViewPay ? formatIDR(employee.baseSalary) : "—"}
        />
        <Row label="Tanggal Masuk" value={employee.hireDate ?? "—"} />
        <Row
          label="Rekening"
          value={
            canViewPay && employee.bankName
              ? `${employee.bankName} ${employee.bankAccount ?? ""}`.trim()
              : "—"
          }
        />
        <Row
          label="No. WhatsApp"
          value={canViewPay && employee.phone ? employee.phone : "—"}
        />
        <Row
          label="Notifikasi WA"
          value={employee.waNotifyOptIn ? "Aktif" : "Nonaktif"}
        />
      </CardContent>
    </Card>
  );
}

export const instant = false;

export default async function KaryawanDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, user] = await Promise.all([params, session.getSession()]);
  if (!user) redirect("/login");
  if (!isUuid(id)) notFound();
  // WorkOS session IDs -> internal UUIDs (cubic P1 karyawan-id:37).
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids;
  const { role } = await requireOrgRole(userId, orgId, "member");
  const employee = await getEmployee(orgId, id);
  if (!employee) notFound();
  // Gaji + rekening sensitif: hanya admin/owner atau karyawan ybs
  // (employees.userId). Member lain tetap melihat direktori.
  const canViewPay = hasRole(role, "admin") || employee.userId === userId;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">
            {employee.name}
          </h1>
          <Badge
            variant={
              employee.status === "active"
                ? "success"
                : employee.status === "suspended"
                  ? "destructive"
                  : "neutral"
            }
            dot
          >
            {STATUS_LABEL[employee.status] ?? employee.status}
          </Badge>
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/karyawan">Kembali</Link>
          </Button>
          <Button asChild size="sm">
            <Link href={`/karyawan/${employee.id}/edit`}>Edit</Link>
          </Button>
        </div>
      </div>

      <EmployeeDataCard employee={employee} canViewPay={canViewPay} />
    </div>
  );
}
