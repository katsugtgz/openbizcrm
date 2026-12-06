import { redirect } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { OrgScopeError, requireOrgRole } from "@/lib/org-scope";
import { isWorkerHeartbeatFresh, requireSession } from "@/lib/whatsapp/service";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Card, CardContent } from "@/components/ui/card";
import { WaSessionPanel } from "@/components/whatsapp/wa-session-panel";

export const metadata = { title: "WhatsApp Gateway" };
export const instant = false;

export default async function WhatsappPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");

  let isAdmin = true;
  try {
    await requireOrgRole(ids.userId, ids.orgId, "admin");
  } catch (e) {
    if (e instanceof OrgScopeError) {
      isAdmin = false;
    } else {
      throw e;
    }
  }

  if (!isAdmin) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          eyebrow="Integrasi"
          title="WhatsApp Gateway"
          description="Kelola sesi pairing WhatsApp dan status worker organisasi."
        />
        <Card>
          <CardContent className="pt-6">
            <EmptyState
              icon={ShieldAlert}
              title="Khusus Admin atau Pemilik"
              description="Pengaturan sesi WhatsApp dan pemindaian QR hanya dapat diakses oleh Admin atau Pemilik organisasi."
            />
          </CardContent>
        </Card>
      </div>
    );
  }

  const row = await requireSession(ids.orgId);
  const hasRecentHeartbeat = isWorkerHeartbeatFresh(row.workerHeartbeatAt);
  const configuredOrgs = (
    process.env.WORKER_ORG_IDS ??
    process.env.WORKER_ORG_ID ??
    ""
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const orgMatchesLocalWorker =
    configuredOrgs.length === 0 || configuredOrgs.includes(ids.orgId);
  const workerConfigured =
    hasRecentHeartbeat ||
    Boolean(
      process.env.WA_AUTH_DIR?.trim() &&
      process.env.WORKER_USER_ID?.trim() &&
      orgMatchesLocalWorker,
    );
  const workerHint = hasRecentHeartbeat
    ? "Worker WhatsApp aktif dan terhubung ke database. Klik Mulai Pairing QR lalu pindai QR dari aplikasi WhatsApp."
    : workerConfigured
      ? "Worker WhatsApp terkonfigurasi. Klik Mulai Pairing QR lalu pindai QR dari aplikasi WhatsApp."
      : "Worker WhatsApp belum terdeteksi aktif untuk organisasi ini. Jalankan worker `bun run wa:worker` di host persisten untuk memunculkan QR pairing.";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Integrasi"
        title="WhatsApp Gateway"
        description="Tautkan nomor WhatsApp organisasi melalui QR pairing dan pantau status antrean outbox."
      />
      <WaSessionPanel
        key={ids.orgId}
        initialSession={{
          status: row.status,
          qrCode: row.qrCode,
          phone: row.phone,
          updatedAt: row.updatedAt.toISOString(),
          workerConfigured,
          workerHint,
        }}
      />
    </div>
  );
}
