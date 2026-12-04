import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { listBranches } from "@/lib/repos/branch-repo";
import { listMembers } from "@/lib/repos/member-repo";
import { getOrg } from "@/lib/repos/org-repo";
import { requireSession as requireWhatsappSession } from "@/lib/whatsapp/service";
import type { WaSessionApiPayload } from "@/app/api/whatsapp/session/route";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { WaSessionPanel } from "@/components/whatsapp/wa-session-panel";
import {
  BranchesSection,
  MembersSection,
  OrgProfileSection,
  WaSettingsSection,
} from "./pengaturan-forms";

export const metadata = { title: "Pengaturan" };

async function PengaturanContent() {
  const user = await session.getSession();
  if (!user) redirect("/login");

  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/login");

  const { role } = await requireOrgRole(ids.userId, ids.orgId, "member");
  const isAdmin = hasRole(role, "admin");
  const isOwner = role === "owner";

  const [org, branchRows, memberRows, waRow] = await Promise.all([
    getOrg(ids.orgId),
    listBranches(ids.userId, ids.orgId),
    listMembers(ids.userId, ids.orgId),
    isAdmin ? requireWhatsappSession(ids.orgId) : Promise.resolve(null),
  ]);

  if (!org) redirect("/dashboard");

  const workerConfigured = isAdmin
    ? Boolean(
        process.env.WA_AUTH_DIR?.trim() && process.env.WORKER_USER_ID?.trim(),
      )
    : false;
  const workerHint = workerConfigured
    ? "Worker WhatsApp terkonfigurasi. Klik Mulai Pairing QR lalu pindai QR dari aplikasi WhatsApp."
    : "Worker WhatsApp (WA_AUTH_DIR / WORKER_USER_ID) belum dikonfigurasi di server ini. Jalankan worker `bun run wa:worker` di host persisten untuk memunculkan QR pairing.";

  const initialWaSession: WaSessionApiPayload | null =
    isAdmin && waRow
      ? {
          status: waRow.status,
          qrCode: waRow.qrCode,
          phone: waRow.phone,
          updatedAt:
            waRow.updatedAt instanceof Date
              ? waRow.updatedAt.toISOString()
              : new Date(waRow.updatedAt).toISOString(),
          workerConfigured,
          workerHint,
        }
      : null;

  return (
    <div className="flex flex-col gap-6">
      <OrgProfileSection
        org={{
          id: org.id,
          name: org.name,
          slug: org.slug,
          workosOrgId: org.workosOrgId,
          waNotifyEnabled: org.waNotifyEnabled,
        }}
        canEdit={isAdmin}
        currentRole={role}
      />

      <BranchesSection
        branches={branchRows.map((b) => ({
          id: b.id,
          name: b.name,
          address: b.address,
        }))}
        canEdit={isAdmin}
      />

      <MembersSection
        members={memberRows.map((m) => ({
          userId: m.user.id,
          name: m.user.name,
          email: m.user.email,
          role: m.membership.role,
        }))}
        currentUserId={ids.userId}
        canAddMember={isAdmin}
        isOwner={isOwner}
      />

      <WaSettingsSection
        waNotifyEnabled={org.waNotifyEnabled}
        waStatus={
          initialWaSession
            ? {
                status: initialWaSession.status,
                phone: initialWaSession.phone,
                workerConfigured: initialWaSession.workerConfigured,
              }
            : {
                status: "disconnected",
                phone: null,
                workerConfigured: false,
              }
        }
        canEdit={isAdmin}
      >
        {initialWaSession && (
          <div className="space-y-3 border-t border-border pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Kelola QR pairing dan status worker langsung dari sini atau buka
                halaman khusus WhatsApp.
              </p>
              <Button asChild variant="outline" size="sm">
                <Link href="/whatsapp">Buka Halaman WhatsApp</Link>
              </Button>
            </div>
            <WaSessionPanel initialSession={initialWaSession} />
          </div>
        )}
      </WaSettingsSection>
    </div>
  );
}

export default function PengaturanPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Ruang Kerja"
        title="Pengaturan Organisasi"
        description="Kelola profil organisasi, lokasi cabang, anggota tim, serta preferensi notifikasi WhatsApp."
      />
      <Suspense
        fallback={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-44 w-full rounded-xl" />
            <Skeleton className="h-44 w-full rounded-xl" />
            <Skeleton className="h-56 w-full rounded-xl" />
          </div>
        }
      >
        <PengaturanContent />
      </Suspense>
    </div>
  );
}
