"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Building2,
  Mail,
  MapPin,
  MessageCircle,
  ShieldCheck,
  UserMinus,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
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
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  acceptInvitationAction,
  addMemberByEmailAction,
  createBranchAction,
  declineInvitationAction,
  removeMemberAction,
  revokeInvitationAction,
  toggleWaNotifyAction,
  updateMemberRoleAction,
  updateOrgProfileAction,
} from "./actions";

export interface PengaturanOrgInfo {
  id: string;
  name: string;
  slug: string;
  workosOrgId: string | null;
  waNotifyEnabled: boolean;
}

export interface PengaturanBranchItem {
  id: string;
  name: string;
  address: string | null;
}

export interface PengaturanMemberItem {
  userId: string;
  name: string | null;
  email: string;
  role: "owner" | "admin" | "member";
}

export interface PengaturanSentInvitation {
  id: string;
  email: string;
  role: "owner" | "admin" | "member";
  expiresAt: string;
}

export interface PengaturanIncomingInvitation {
  id: string;
  orgId: string;
  orgName: string;
  role: "owner" | "admin" | "member";
  expiresAt: string;
}

export interface PengaturanWaStatus {
  status: string;
  phone: string | null;
  workerConfigured: boolean;
}

const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

const ROLE_VARIANT: Record<string, "info" | "purple" | "neutral"> = {
  owner: "info",
  admin: "purple",
  member: "neutral",
};

const WA_STATUS_LABEL: Record<string, string> = {
  connected: "Terhubung",
  connecting: "Menghubungkan",
  qr: "Menunggu Scan QR",
  disconnected: "Terputus",
};

const WA_STATUS_VARIANT: Record<
  string,
  "success" | "warning" | "neutral" | "destructive"
> = {
  connected: "success",
  connecting: "warning",
  qr: "warning",
  disconnected: "neutral",
};

export function OrgProfileSection({
  org,
  canEdit,
  currentRole,
}: {
  org: PengaturanOrgInfo;
  canEdit: boolean;
  currentRole: "owner" | "admin" | "member";
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [draftName, setDraftName] = React.useState<string | null>(null);
  const [draftSlug, setDraftSlug] = React.useState<string | null>(null);

  function submitProfile(fd: FormData) {
    if (pending) return;
    startTransition(async () => {
      const res = await updateOrgProfileAction(fd);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setDraftName(String(fd.get("name") ?? "").trim());
      setDraftSlug(
        String(fd.get("slug") ?? "")
          .trim()
          .toLowerCase(),
      );
      toast.success(res.message);
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Building2 className="size-4 text-brand-text" aria-hidden="true" />
            <CardTitle className="text-base">Profil Organisasi</CardTitle>
          </div>
          <Badge variant={ROLE_VARIANT[currentRole] ?? "neutral"}>
            Peran Anda: {ROLE_LABEL[currentRole] ?? currentRole}
          </Badge>
        </div>
        <CardDescription>
          Identitas tenant aktif yang muncul di switcher dan dokumen resmi.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {canEdit ? (
          <form action={submitProfile} className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="org-name">Nama Organisasi</Label>
                <Input
                  id="org-name"
                  name="name"
                  value={draftName ?? org.name}
                  onChange={(e) => setDraftName(e.target.value)}
                  required
                  minLength={2}
                  maxLength={120}
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="org-slug">Slug</Label>
                <Input
                  id="org-slug"
                  name="slug"
                  value={draftSlug ?? org.slug}
                  onChange={(e) => setDraftSlug(e.target.value)}
                  required
                  pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-xs text-muted-foreground">
                WorkOS Org ID:{" "}
                <code className="font-mono">
                  {org.workosOrgId ?? "Tidak tertaut (mode lokal/showcase)"}
                </code>
              </p>
              <Button type="submit" disabled={pending}>
                {pending ? "Menyimpan…" : "Simpan Profil"}
              </Button>
            </div>
          </form>
        ) : (
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Nama</dt>
              <dd className="font-medium text-foreground">{org.name}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Slug</dt>
              <dd className="font-mono text-foreground">{org.slug}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">WorkOS Org ID</dt>
              <dd className="font-mono text-foreground">
                {org.workosOrgId ?? "—"}
              </dd>
            </div>
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

export function BranchesSection({
  branches,
  canEdit,
}: {
  branches: PengaturanBranchItem[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [branchName, setBranchName] = React.useState("");
  const [branchAddress, setBranchAddress] = React.useState("");

  function submitBranch(fd: FormData) {
    if (pending) return;
    startTransition(async () => {
      const res = await createBranchAction(fd);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setBranchName("");
      setBranchAddress("");
      toast.success(res.message);
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <MapPin className="size-4 text-brand-text" aria-hidden="true" />
          <CardTitle className="text-base">Manajemen Cabang</CardTitle>
        </div>
        <CardDescription>
          Daftar lokasi kantor dan cabang operasional untuk karyawan dan
          presensi.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {branches.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Belum ada cabang terdaftar.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nama Cabang</TableHead>
                <TableHead>Alamat</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {branches.map((branch) => (
                <TableRow key={branch.id}>
                  <TableCell className="font-medium">{branch.name}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {branch.address || "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {canEdit && (
          <form
            action={submitBranch}
            className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_1.4fr_auto] sm:items-end"
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="branch-name">Nama Cabang Baru</Label>
              <Input
                id="branch-name"
                name="name"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                placeholder="Mis. Cabang Bandung"
                required
                minLength={2}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="branch-address">Alamat (opsional)</Label>
              <Input
                id="branch-address"
                name="address"
                value={branchAddress}
                onChange={(e) => setBranchAddress(e.target.value)}
                placeholder="Jl. Asia Afrika No. 45"
              />
            </div>
            <Button type="submit" disabled={pending}>
              {pending ? "Menambah…" : "Tambah Cabang"}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function MemberRoleSelect({
  member,
  disabled,
  onRoleUpdate,
}: {
  member: PengaturanMemberItem;
  disabled: boolean;
  onRoleUpdate: (
    targetUserId: string,
    nextRole: "member" | "admin" | "owner",
  ) => Promise<void>;
}) {
  const [optimisticRole, setOptimisticRole] = React.useOptimistic(member.role);
  const [pending, startTransition] = React.useTransition();

  return (
    <NativeSelect
      aria-label={`Peran untuk ${member.email}`}
      value={optimisticRole}
      disabled={disabled || pending}
      onChange={(e) => {
        const nextRole = e.target.value as "member" | "admin" | "owner";
        startTransition(async () => {
          setOptimisticRole(nextRole);
          await onRoleUpdate(member.userId, nextRole);
        });
      }}
    >
      <option value="member">Member</option>
      <option value="admin">Admin</option>
      <option value="owner">Owner</option>
    </NativeSelect>
  );
}

function IncomingInvitationsBanner({
  invitations,
  pending,
  onRespond,
}: {
  invitations: PengaturanIncomingInvitation[];
  pending: boolean;
  onRespond: (invitationId: string, accept: boolean) => void;
}) {
  if (invitations.length === 0) return null;
  return (
    <div className="space-y-2 rounded-xl border border-status-info-border/75 bg-status-info-bg/40 p-3.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
        <Mail className="size-3.5 text-brand-text" aria-hidden="true" />
        Undangan Organisasi untuk Anda
      </div>
      <div className="space-y-2">
        {invitations.map((inv) => (
          <div
            key={inv.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs"
          >
            <span>
              Anda diundang bergabung ke{" "}
              <strong className="font-semibold text-foreground">
                {inv.orgName}
              </strong>{" "}
              sebagai{" "}
              <Badge variant={ROLE_VARIANT[inv.role] ?? "neutral"}>
                {ROLE_LABEL[inv.role] ?? inv.role}
              </Badge>
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                disabled={pending}
                onClick={() => onRespond(inv.id, true)}
              >
                Terima
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => onRespond(inv.id, false)}
              >
                Tolak
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SentInvitationsList({
  invitations,
  pending,
  onRevoke,
}: {
  invitations: PengaturanSentInvitation[];
  pending: boolean;
  onRevoke: (invitationId: string) => void;
}) {
  if (invitations.length === 0) return null;
  return (
    <div className="space-y-2 border-t border-border pt-4">
      <p className="text-xs font-medium text-muted-foreground">
        Undangan Menunggu Persetujuan ({invitations.length})
      </p>
      <div className="space-y-1.5">
        {invitations.map((inv) => (
          <div
            key={inv.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-xs"
          >
            <div className="flex items-center gap-2">
              <span className="font-medium text-foreground">{inv.email}</span>
              <Badge variant={ROLE_VARIANT[inv.role] ?? "neutral"}>
                {ROLE_LABEL[inv.role] ?? inv.role}
              </Badge>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => onRevoke(inv.id)}
            >
              Batalkan
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

function InviteMemberForm({
  isOwner,
  onInvited,
}: {
  isOwner: boolean;
  onInvited: () => void;
}) {
  const [pending, startTransition] = React.useTransition();
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState<"member" | "admin" | "owner">(
    "member",
  );

  function submitInvite(fd: FormData) {
    if (pending) return;
    startTransition(async () => {
      const res = await addMemberByEmailAction(fd);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setEmail("");
      setRole("member");
      toast.success(res.message);
      onInvited();
    });
  }

  return (
    <form
      action={submitInvite}
      className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-[1.5fr_1fr_auto] sm:items-end"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="member-email">Email Undangan Anggota</Label>
        <Input
          id="member-email"
          name="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="pengguna@contoh.co.id"
          required
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="member-role">Peran</Label>
        <NativeSelect
          id="member-role"
          name="role"
          value={role}
          onChange={(e) =>
            setRole(e.target.value as "member" | "admin" | "owner")
          }
        >
          <option value="member">Member</option>
          <option value="admin">Admin</option>
          {isOwner && <option value="owner">Owner</option>}
        </NativeSelect>
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? "Mengirim…" : "Kirim Undangan"}
      </Button>
    </form>
  );
}

export function MembersSection({
  members,
  sentInvitations = [],
  incomingInvitations = [],
  currentUserId,
  canAddMember,
  isOwner,
}: {
  members: PengaturanMemberItem[];
  sentInvitations?: PengaturanSentInvitation[];
  incomingInvitations?: PengaturanIncomingInvitation[];
  currentUserId: string;
  canAddMember: boolean;
  isOwner: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  async function handleRoleUpdate(
    targetUserId: string,
    nextRole: "member" | "admin" | "owner",
  ) {
    const fd = new FormData();
    fd.set("targetUserId", targetUserId);
    fd.set("role", nextRole);
    const res = await updateMemberRoleAction(fd);
    if (!res.ok) {
      toast.error(res.error);
      router.refresh();
      return;
    }
    toast.success(res.message);
    router.refresh();
  }

  function handleRemoveMember(targetUserId: string) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("targetUserId", targetUserId);
      const res = await removeMemberAction(fd);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message);
      router.refresh();
    });
  }

  function handleRevokeInvite(invitationId: string) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("invitationId", invitationId);
      const res = await revokeInvitationAction(fd);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message);
      router.refresh();
    });
  }

  function handleIncomingInvite(invitationId: string, accept: boolean) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("invitationId", invitationId);
      const res = accept
        ? await acceptInvitationAction(fd)
        : await declineInvitationAction(fd);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message);
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Users className="size-4 text-brand-text" aria-hidden="true" />
          <CardTitle className="text-base">Anggota & Peran</CardTitle>
        </div>
        <CardDescription>
          Kelola akses pengguna yang tergabung di organisasi ini.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <IncomingInvitationsBanner
          invitations={incomingInvitations}
          pending={pending}
          onRespond={handleIncomingInvite}
        />

        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nama</TableHead>
              <TableHead>Email</TableHead>
              <TableHead className="w-44">Peran</TableHead>
              {isOwner && (
                <TableHead className="w-28 text-right">Aksi</TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((m) => (
              <TableRow key={m.userId}>
                <TableCell className="font-medium">
                  {m.name || m.email.split("@")[0]}
                  {m.userId === currentUserId && (
                    <Badge variant="neutral" className="ml-2 text-[10px]">
                      Anda
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {m.email}
                </TableCell>
                <TableCell>
                  {isOwner ? (
                    <MemberRoleSelect
                      member={m}
                      disabled={pending}
                      onRoleUpdate={handleRoleUpdate}
                    />
                  ) : (
                    <Badge variant={ROLE_VARIANT[m.role] ?? "neutral"}>
                      {ROLE_LABEL[m.role] ?? m.role}
                    </Badge>
                  )}
                </TableCell>
                {isOwner && (
                  <TableCell className="text-right">
                    {m.userId !== currentUserId && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={pending}
                        className="text-destructive hover:text-destructive"
                        onClick={() => handleRemoveMember(m.userId)}
                      >
                        <UserMinus className="size-3.5" aria-hidden="true" />
                        Cabut
                      </Button>
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>

        {canAddMember && (
          <SentInvitationsList
            invitations={sentInvitations}
            pending={pending}
            onRevoke={handleRevokeInvite}
          />
        )}

        {canAddMember && (
          <InviteMemberForm
            isOwner={isOwner}
            onInvited={() => router.refresh()}
          />
        )}
      </CardContent>
    </Card>
  );
}

export function WaSettingsSection({
  waNotifyEnabled,
  waStatus,
  canEdit,
  children,
}: {
  waNotifyEnabled: boolean;
  waStatus: PengaturanWaStatus | null;
  canEdit: boolean;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const [optimisticChecked, setOptimisticChecked] =
    React.useOptimistic(waNotifyEnabled);
  const [pending, startTransition] = React.useTransition();

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageCircle
              className="size-4 text-brand-text"
              aria-hidden="true"
            />
            <CardTitle className="text-base">
              Notifikasi WhatsApp HR & Sesi
            </CardTitle>
          </div>
          {waStatus && (
            <Badge variant={WA_STATUS_VARIANT[waStatus.status] ?? "neutral"}>
              {WA_STATUS_LABEL[waStatus.status] ?? waStatus.status}
            </Badge>
          )}
        </div>
        <CardDescription>
          Kontrol pengiriman notifikasi slip gaji, keterlambatan, penalti, dan
          pengumuman via WhatsApp.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-muted/30 p-3.5">
          <div className="space-y-0.5">
            <Label htmlFor="wa-notify-switch" className="text-sm font-medium">
              Aktifkan Notifikasi WhatsApp HR
            </Label>
            <p className="text-xs text-muted-foreground">
              {canEdit
                ? "Bila dimatikan, pesan HR tidak akan masuk ke antrean outbox."
                : "Hanya Admin atau Owner yang dapat mengubah pengaturan ini."}
            </p>
          </div>
          <Switch
            id="wa-notify-switch"
            checked={optimisticChecked}
            disabled={!canEdit || pending}
            onCheckedChange={(next) => {
              startTransition(async () => {
                setOptimisticChecked(next);
                const res = await toggleWaNotifyAction(next);
                if (!res.ok) {
                  toast.error(res.error);
                  return;
                }
                toast.success(res.message);
                router.refresh();
              });
            }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3.5 py-2.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck
              className="size-3.5 text-brand-text"
              aria-hidden="true"
            />
            {waStatus === null
              ? "Status koneksi WhatsApp dan pairing worker hanya ditampilkan untuk Admin atau Owner."
              : waStatus.phone
                ? `Nomor sesi: ${waStatus.phone}`
                : waStatus.workerConfigured
                  ? "Worker WhatsApp terkonfigurasi dan siap pairing QR."
                  : "Worker Baileys belum dijalankan di lingkungan ini (mode serverless/showcase)."}
          </span>
        </div>

        {children}
      </CardContent>
    </Card>
  );
}
