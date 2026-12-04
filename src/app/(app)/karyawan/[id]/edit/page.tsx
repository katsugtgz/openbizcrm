import Link from "next/link";
import { notFound } from "next/navigation";
import { getEmployee, listLinkedUserIds } from "@/lib/repos/hrm-repo";
import { listMembers } from "@/lib/repos/member-repo";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import { updateEmployeeAction } from "../../actions";
import { EmployeeForm } from "../../employee-form";
import { Button } from "@/components/ui/button";

export const instant = false;

export default async function KaryawanEditPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const [{ id }, sp, { userId, orgId }] = await Promise.all([
    params,
    searchParams,
    requireWorkspaceSession("admin"),
  ]);
  const employee = await getEmployee(orgId, id);
  if (!employee) notFound();
  // Sembunyikan user tertaut ke karyawan LAIN (cubic pr10 r2:2232);
  // tautan milik sendiri tetap ditawarkan agar tak terlepas diam-diam.
  const [linkedIds, allMembers] = await Promise.all([
    listLinkedUserIds(orgId),
    listMembers(userId, orgId),
  ]);
  const linked = new Set(linkedIds);
  if (employee.userId) linked.delete(employee.userId);
  const members = allMembers
    .filter((m) => !linked.has(m.user.id))
    .map((m) => ({ id: m.user.id, name: m.user.name, email: m.user.email }));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Edit: {employee.name}
        </h1>
        <Button asChild variant="outline" size="sm">
          <Link href="/karyawan">Kembali</Link>
        </Button>
      </div>
      {sp.error && (
        <p role="alert" className="text-sm text-destructive">
          {sp.error}
        </p>
      )}
      <EmployeeForm
        employee={employee}
        members={members}
        action={updateEmployeeAction}
      />
    </div>
  );
}
