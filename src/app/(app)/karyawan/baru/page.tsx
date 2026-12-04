import Link from "next/link";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import { listMembers } from "@/lib/repos/member-repo";
import { listLinkedUserIds } from "@/lib/repos/hrm-repo";
import { createEmployeeAction } from "../actions";
import { EmployeeForm } from "../employee-form";
import { Button } from "@/components/ui/button";

export const instant = false;

export default async function KaryawanBaruPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const [sp, { userId, orgId }] = await Promise.all([
    searchParams,
    requireWorkspaceSession("admin"),
  ]);
  // Sembunyikan user yang sudah tertaut (cubic pr10 r2:2232): memilihnya
  // pasti gagal validasi — jangan tawarkan.
  const [linkedIds, allMembers] = await Promise.all([
    listLinkedUserIds(orgId),
    listMembers(userId, orgId),
  ]);
  const linked = new Set(linkedIds);
  const members = allMembers
    .filter((m) => !linked.has(m.user.id))
    .map((m) => ({ id: m.user.id, name: m.user.name, email: m.user.email }));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Karyawan Baru</h1>
        <Button asChild variant="outline" size="sm">
          <Link href="/karyawan">Kembali</Link>
        </Button>
      </div>
      {sp.error && (
        <p role="alert" className="text-sm text-destructive">
          {sp.error}
        </p>
      )}
      <EmployeeForm members={members} action={createEmployeeAction} />
    </div>
  );
}
