import { redirect } from "next/navigation";
import { Megaphone } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { listAnnouncements } from "@/lib/announcements/service";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { NewAnnouncementDialog } from "./announcement-dialog";

export const metadata = { title: "Pengumuman" };

function formatWIB(date: Date): string {
  const shifted = new Date(date.getTime() + 7 * 60 * 60_000);
  return shifted.toISOString().replace("T", " ").slice(0, 16) + " WIB";
}

export const instant = false;

export default async function PengumumanPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  await requireOrgRole(ids.userId, ids.orgId, "member");
  const items = await listAnnouncements(ids.orgId);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Ruang Kerja"
        title="Pengumuman"
        description="Kabar dan informasi internal organisasi untuk seluruh anggota."
        actions={<NewAnnouncementDialog />}
      />
      {items.length === 0 ? (
        <Card>
          <CardContent className="pt-5">
            <EmptyState
              icon={Megaphone}
              title="Belum ada pengumuman"
              description="Publikasikan pengumuman pertama agar informasi penting cepat menjangkau seluruh tim."
            />
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {items.map((a) => (
            <Card key={a.id}>
              <CardHeader>
                <CardTitle className="text-base">{a.title}</CardTitle>
                <CardDescription>{formatWIB(a.createdAt)}</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="whitespace-pre-wrap text-sm">{a.body}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
