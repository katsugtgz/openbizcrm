import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { redirect } from "next/navigation";
import { CalendarCheck, CalendarClock, CalendarOff } from "lucide-react";
import {
  listLeaveRequests,
  listBalances,
  getEmployeeByUser,
} from "@/lib/leave/repo";
import { submitLeaveAction, actLeaveAction } from "./actions";
import { LeaveToasts } from "./toasts";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Suspense } from "react";

const TYPE_LABEL: Record<string, string> = {
  cuti: "Cuti",
  izin: "Izin",
  sakit: "Sakit",
  wfh: "WFH",
};

const STATUS_VARIANT: Record<string, "warning" | "success" | "destructive"> = {
  pending: "warning",
  approved: "success",
  rejected: "destructive",
};

const STATUS_LABEL: Record<string, string> = {
  pending: "Menunggu",
  approved: "Disetujui",
  rejected: "Ditolak",
};

type Balances = Awaited<ReturnType<typeof listBalances>>;

function BalanceCard({
  kind,
  balances,
  year,
}: {
  kind: "cuti" | "izin";
  balances: Balances;
  year: number;
}) {
  const bal = balances[0];
  const remaining = bal
    ? kind === "cuti"
      ? bal.cutiRemaining
      : bal.izinRemaining
    : null;
  return (
    <StatCard
      label={`Sisa ${TYPE_LABEL[kind]} ${year}`}
      value={remaining !== null ? `${remaining} hari` : "—"}
      sublabel={kind === "cuti" ? "Berlaku sejak 1 Juli" : "Berlaku sebelum 1 Juli"}
      icon={kind === "cuti" ? CalendarCheck : CalendarClock}
      tone={kind === "cuti" ? "brand" : "teal"}
    />
  );
}

async function LeaveSection({
  userId,
  orgId,
}: {
  userId: string;
  orgId: string;
}) {
  const year = new Date().getFullYear();
  const requests = await listLeaveRequests(userId, orgId);
  const employee = await getEmployeeByUser(userId, orgId);
  const balances = employee ? await listBalances(userId, orgId, year) : [];

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <BalanceCard kind="cuti" balances={balances} year={year} />
        <BalanceCard kind="izin" balances={balances} year={year} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Ajukan Cuti / Izin</CardTitle>
          <CardDescription>
            Izin otomatis untuk tanggal sebelum 1 Juli; cuti sejak 1 Juli.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={submitLeaveAction} className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="startDate">Tanggal mulai</Label>
                <Input id="startDate" name="startDate" type="date" required />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="endDate">Tanggal selesai</Label>
                <Input id="endDate" name="endDate" type="date" required />
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="type">Jenis</Label>
              <NativeSelect id="type" name="type" defaultValue="">
                <option value="">Otomatis (dari tanggal)</option>
                <option value="cuti">Cuti</option>
                <option value="izin">Izin</option>
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="reason">Alasan</Label>
              <Textarea id="reason" name="reason" rows={2} />
            </div>
            <Button type="submit" className="w-fit">
              Ajukan
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Riwayat Pengajuan</CardTitle>
        </CardHeader>
        <CardContent>
          {requests.length === 0 ? (
            <EmptyState
              icon={CalendarOff}
              title="Belum ada pengajuan cuti/izin"
              description="Ajukan cuti atau izin lewat formulir di atas untuk memantau status persetujuan."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Karyawan</TableHead>
                  <TableHead>Jenis</TableHead>
                  <TableHead>Tanggal</TableHead>
                  <TableHead>Hari</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {requests.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{r.requesterName ?? "—"}</TableCell>
                    <TableCell>{TYPE_LABEL[r.type] ?? r.type}</TableCell>
                    <TableCell>
                      {r.startDate} s/d {r.endDate}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {Math.round(
                        (Date.parse(r.endDate) - Date.parse(r.startDate)) /
                          86_400_000,
                      ) + 1}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={STATUS_VARIANT[r.status] ?? "neutral"}
                        dot
                      >
                        {STATUS_LABEL[r.status] ?? r.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {r.status === "pending" && r.currentApproverId ? (
                        <form
                          action={actLeaveAction}
                          className="inline-flex gap-2"
                        >
                          <input
                            type="hidden"
                            name="approvalId"
                            value={r.approvalId ?? ""}
                          />
                          <Button
                            type="submit"
                            name="decision"
                            value="approve"
                            size="sm"
                            variant="outline"
                          >
                            Setujui
                          </Button>
                          <Button
                            type="submit"
                            name="decision"
                            value="reject"
                            size="sm"
                            variant="destructive"
                          >
                            Tolak
                          </Button>
                        </form>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function SectionSkeleton() {
  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {[0, 1].map((i) => (
          <Card key={i}>
            <CardHeader>
              <Skeleton className="h-4 w-32" />
            </CardHeader>
            <CardContent>
              <Skeleton className="h-9 w-16" />
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <Skeleton className="h-5 w-40" />
        </CardHeader>
        <CardContent className="space-y-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </CardContent>
      </Card>
    </>
  );
}

export const instant = false;

export default async function CutiPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const user = await session.getSession();
  if (!user) redirect("/login");
  // WorkOS session IDs -> internal UUIDs (cubic P1 cuti-page:102).
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids;
  const sp = await searchParams;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="SDM & Tim"
        title="Cuti & Izin"
        description="Ajukan cuti atau izin dan pantau status persetujuan berjenjang."
      />
      <Suspense fallback={<SectionSkeleton />}>
        <LeaveSection userId={userId} orgId={orgId} />
      </Suspense>
      {/* hasil server action via searchParams -> toast klien */}
      <LeaveToasts ok={sp.ok} error={sp.error} />
    </div>
  );
}
