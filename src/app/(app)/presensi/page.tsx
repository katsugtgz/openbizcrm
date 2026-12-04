import { Suspense } from "react";
import { jakartaMonthISO, periodFromRaw } from "@/lib/date";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import { getEmployeeByUser } from "@/lib/repos/hrm-repo";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { PresensiForm } from "./presensi-form";
import { MiniCalendar } from "./mini-calendar";

export const metadata = { title: "Presensi" };

async function CalendarSection({
  orgId,
  userId,
  month,
}: {
  orgId: string;
  userId: string;
  month: string;
}) {
  const employee = await getEmployeeByUser(orgId, userId);
  return (
    <MiniCalendar
      orgId={orgId}
      employeeId={employee?.id ?? null}
      month={month}
    />
  );
}

function CalendarSkeleton() {
  return (
    <Card>
      <CardHeader>
        <Skeleton className="h-5 w-44" />
      </CardHeader>
      <CardContent>
        <Skeleton className="h-56 w-full" />
      </CardContent>
    </Card>
  );
}

export const instant = false;

export default async function PresensiPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string }>;
}) {
  const { userId, orgId } = await requireWorkspaceSession("member");
  const sp = await searchParams;
  const month = periodFromRaw(sp.m) ?? jakartaMonthISO(new Date());

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="SDM & Tim"
        title="Presensi"
        description="Catat kehadiran harian dengan verifikasi lokasi kantor atau Wi-Fi kantor."
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Hari ini</CardTitle>
          </CardHeader>
          <CardContent>
            <PresensiForm />
          </CardContent>
        </Card>
        <Suspense fallback={<CalendarSkeleton />}>
          <CalendarSection orgId={orgId} userId={userId} month={month} />
        </Suspense>
      </div>
    </div>
  );
}
