import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { listBranches } from "@/lib/repos/branch-repo";
import {
  listMyPendingInvitations,
  listOrgInvitations,
} from "@/lib/repos/invitation-repo";
import { listMembers } from "@/lib/repos/member-repo";
import { getOrg } from "@/lib/repos/org-repo";
import { getUserByWorkosId } from "@/lib/repos/user-repo";
import {
  isWorkerHeartbeatFresh,
  requireSession as requireWhatsappSession,
} from "@/lib/whatsapp/service";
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

type WhatsappSessionRow = Awaited<ReturnType<typeof requireWhatsappSession>>;
type IncomingInviteRow = Awaited<
  ReturnType<typeof listMyPendingInvitations>
>[number];

function mapIncomingInvitations(myInvites: IncomingInviteRow[]) {
  return myInvites.map((inv) => ({
    id: inv.id,
    orgId: inv.orgId,
    orgName: inv.orgName,
    role: inv.role,
    expiresAt: inv.expiresAt.toISOString(),
  }));
}

function buildInitialWaSession(
  orgId: string,
  waRow: WhatsappSessionRow | null,
): WaSessionApiPayload | null {
  if (!waRow) return null;
  const hasRecentHeartbeat = isWorkerHeartbeatFresh(waRow.workerHeartbeatAt);
  const configuredOrgs = (
    process.env.WORKER_ORG_IDS ??
    process.env.WORKER_ORG_ID ??
    ""
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const orgMatchesLocalWorker =
    configuredOrgs.length === 0 || configuredOrgs.includes(orgId);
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

  return {
    status: waRow.status,
    qrCode: waRow.qrCode,
    phone: waRow.phone,
    updatedAt:
      waRow.updatedAt instanceof Date
        ? waRow.updatedAt.toISOString()
        : new Date(waRow.updatedAt).toISOString(),
    workerConfigured,
    workerHint,
  };
}

// M1 + H4: A signed-in user removed from their only org (or not yet in one)
// can still view and accept pending organization invitations without hitting
// a /pengaturan <-> /login redirect loop.
async function NoOrgInvitationsView({
  workosUserId,
}: {
  workosUserId: string;
}) {
  const dbUser = await getUserByWorkosId(workosUserId);
  const myInvites = dbUser ? await listMyPendingInvitations(dbUser.id) : [];
  return (
    <div className="flex flex-col gap-6">
      <MembersSection
        key="no-org-invites"
        members={[]}
        sentInvitations={[]}
        incomingInvitations={mapIncomingInvitations(myInvites)}
        currentUserId={dbUser?.id ?? ""}
        canAddMember={false}
        isOwner={false}
      />
    </div>
  );
}

async function PengaturanContent() {
  const user = await session.getSession();
  if (!user) redirect("/login");

  const ids = await resolveSessionIds(user);
  if (!ids) return <NoOrgInvitationsView workosUserId={user.id} />;

  const { role } = await requireOrgRole(ids.userId, ids.orgId, "member");
  const isAdmin = hasRole(role, "admin");
  const isOwner = role === "owner";

  const [org, branchRows, memberRows, waRow, sentInvites, myInvites] =
    await Promise.all([
      getOrg(ids.orgId),
      listBranches(ids.userId, ids.orgId),
      listMembers(ids.userId, ids.orgId),
      isAdmin ? requireWhatsappSession(ids.orgId) : Promise.resolve(null),
      isAdmin ? listOrgInvitations(ids.userId, ids.orgId) : Promise.resolve([]),
      listMyPendingInvitations(ids.userId),
    ]);

  if (!org) redirect("/dashboard");

  const initialWaSession = isAdmin
    ? buildInitialWaSession(ids.orgId, waRow)
    : null;

  return (
    <div className="flex flex-col gap-6">
      <OrgProfileSection
        key={org.id}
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
        key={`branches-${org.id}`}
        branches={branchRows.map((b) => ({
          id: b.id,
          name: b.name,
          address: b.address,
        }))}
        canEdit={isAdmin}
      />

      <MembersSection
        key={`members-${org.id}`}
        members={memberRows.map((m) => ({
          userId: m.user.id,
          name: m.user.name,
          email: m.user.email,
          role: m.membership.role,
        }))}
        sentInvitations={sentInvites.map((inv) => ({
          id: inv.id,
          email: inv.email,
          role: inv.role,
          expiresAt: inv.expiresAt.toISOString(),
        }))}
        incomingInvitations={mapIncomingInvitations(myInvites)}
        currentUserId={ids.userId}
        canAddMember={isAdmin}
        isOwner={isOwner}
      />

      <WaSettingsSection
        key={`wa-settings-${org.id}`}
        waNotifyEnabled={org.waNotifyEnabled}
        waStatus={
          initialWaSession
            ? {
                status: initialWaSession.status,
                phone: initialWaSession.phone,
                workerConfigured: initialWaSession.workerConfigured,
              }
            : null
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
            <WaSessionPanel key={org.id} initialSession={initialWaSession} />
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
