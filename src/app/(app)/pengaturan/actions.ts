"use server";

import { revalidatePath } from "next/cache";
import { isUuid } from "@/app/api/_lib/guards";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { assertInternalId, requireOrgRole, type Role } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { createBranch } from "@/lib/repos/branch-repo";
import {
  acceptOrgInvitation,
  createOrgInvitation,
  declineOrgInvitation,
  revokeOrgInvitation,
} from "@/lib/repos/invitation-repo";
import { removeMember, updateMemberRole } from "@/lib/repos/member-repo";
import { setOrgWaNotifyEnabled, updateOrg } from "@/lib/repos/org-repo";
import { getUserByWorkosId } from "@/lib/repos/user-repo";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";

export type PengaturanActionResult =
  { ok: true; message: string } | { ok: false; error: string };

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_ROLES = new Set<Role>(["member", "admin", "owner"]);

function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code =
    (error as { code?: unknown }).code ??
    (error as { cause?: { code?: unknown } }).cause?.code;
  return code === "23505";
}

async function requireSessionIds() {
  const user = await session.getSession();
  if (!user) {
    throw new ValidationError("Sesi tidak ditemukan. Silakan masuk kembali.");
  }
  const ids = await resolveSessionIds(user);
  if (!ids) {
    throw new ValidationError("Organisasi aktif tidak ditemukan.");
  }
  return ids;
}

/** Resolve authenticated user's internal ID even when they have no active org yet (M1 + H4). */
async function requireAuthenticatedUserId(): Promise<string> {
  const user = await session.getSession();
  if (!user) {
    throw new ValidationError("Sesi tidak ditemukan. Silakan masuk kembali.");
  }
  const dbUser = await getUserByWorkosId(user.id);
  if (!dbUser) {
    throw new ValidationError("Akun pengguna tidak ditemukan.");
  }
  return dbUser.id;
}

export async function updateOrgProfileAction(
  formData: FormData,
): Promise<PengaturanActionResult> {
  try {
    const { userId, orgId } = await requireSessionIds();
    const name = String(formData.get("name") ?? "").trim();
    const slug = String(formData.get("slug") ?? "")
      .trim()
      .toLowerCase();

    if (name.length < 2 || name.length > 120) {
      throw new ValidationError("Nama organisasi harus 2–120 karakter.");
    }
    if (slug.length < 2 || slug.length > 64 || !SLUG_RE.test(slug)) {
      throw new ValidationError(
        "Slug hanya boleh berisi huruf kecil, angka, dan tanda hubung (-).",
      );
    }

    try {
      await updateOrg(userId, orgId, { name, slug });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ValidationError("Slug organisasi sudah digunakan.");
      }
      throw err;
    }

    await recordAudit({
      orgId,
      userId,
      action: "org.profile.update",
      entity: "organization",
      entityId: orgId,
      metadata: { name, slug },
    });

    revalidatePath("/pengaturan");
    revalidatePath("/", "layout");
    return { ok: true, message: "Profil organisasi diperbarui." };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal memperbarui profil organisasi."),
    };
  }
}

export async function createBranchAction(
  formData: FormData,
): Promise<PengaturanActionResult> {
  try {
    const { userId, orgId } = await requireSessionIds();
    const name = String(formData.get("name") ?? "").trim();
    const addressRaw = String(formData.get("address") ?? "").trim();
    const address = addressRaw.length > 0 ? addressRaw : null;

    if (name.length < 2 || name.length > 100) {
      throw new ValidationError("Nama cabang harus 2–100 karakter.");
    }
    if (address && address.length > 255) {
      throw new ValidationError("Alamat cabang maksimal 255 karakter.");
    }

    let branchId: string;
    try {
      const branch = await createBranch(userId, orgId, { name, address });
      branchId = branch.id;
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ValidationError("Nama cabang sudah ada di organisasi ini.");
      }
      throw err;
    }

    await recordAudit({
      orgId,
      userId,
      action: "org.branch.create",
      entity: "branch",
      entityId: branchId,
      metadata: { name },
    });

    revalidatePath("/pengaturan");
    return { ok: true, message: `Cabang "${name}" ditambahkan.` };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menambahkan cabang."),
    };
  }
}

/**
 * Invite a member by email (H4 + M3).
 * Creates a pending invitation requiring recipient consent rather than probing
 * global `users` or forcing non-consensual membership, eliminating cross-tenant
 * account enumeration and PII disclosure.
 */
export async function addMemberByEmailAction(
  formData: FormData,
): Promise<PengaturanActionResult> {
  try {
    const { userId, orgId } = await requireSessionIds();
    const email = String(formData.get("email") ?? "")
      .trim()
      .toLowerCase();
    const roleRaw = String(formData.get("role") ?? "member").trim() as Role;

    if (!EMAIL_RE.test(email)) {
      throw new ValidationError("Format email tidak valid.");
    }
    if (!VALID_ROLES.has(roleRaw)) {
      throw new ValidationError("Peran anggota tidak valid.");
    }

    await requireOrgRole(
      userId,
      orgId,
      roleRaw === "owner" ? "owner" : "admin",
    );

    try {
      await createOrgInvitation(userId, orgId, email, roleRaw);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ValidationError(
          "Undangan aktif untuk email tersebut sudah ada.",
        );
      }
      throw err;
    }

    revalidatePath("/pengaturan");
    return {
      ok: true,
      message: `Undangan untuk ${email} (${roleRaw}) dikirim. Penerima perlu menyetujui undangan untuk bergabung.`,
    };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mengirim undangan anggota."),
    };
  }
}

export async function revokeInvitationAction(
  formData: FormData,
): Promise<PengaturanActionResult> {
  try {
    const { userId, orgId } = await requireSessionIds();
    const invitationId = String(formData.get("invitationId") ?? "").trim();
    if (!isUuid(invitationId)) {
      throw new ValidationError("ID undangan tidak valid.");
    }
    await revokeOrgInvitation(userId, orgId, invitationId);
    revalidatePath("/pengaturan");
    return { ok: true, message: "Undangan dibatalkan." };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal membatalkan undangan."),
    };
  }
}

export async function acceptInvitationAction(
  formData: FormData,
): Promise<PengaturanActionResult> {
  try {
    const userId = await requireAuthenticatedUserId();
    const invitationId = String(formData.get("invitationId") ?? "").trim();
    if (!isUuid(invitationId)) {
      throw new ValidationError("ID undangan tidak valid.");
    }
    await acceptOrgInvitation(userId, invitationId);
    revalidatePath("/pengaturan");
    revalidatePath("/", "layout");
    return {
      ok: true,
      message:
        "Undangan diterima. Organisasi kini tersedia di pemilih organisasi.",
    };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menerima undangan."),
    };
  }
}

export async function declineInvitationAction(
  formData: FormData,
): Promise<PengaturanActionResult> {
  try {
    const userId = await requireAuthenticatedUserId();
    const invitationId = String(formData.get("invitationId") ?? "").trim();
    if (!isUuid(invitationId)) {
      throw new ValidationError("ID undangan tidak valid.");
    }
    await declineOrgInvitation(userId, invitationId);
    revalidatePath("/pengaturan");
    return { ok: true, message: "Undangan ditolak." };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menolak undangan."),
    };
  }
}

export async function updateMemberRoleAction(
  formData: FormData,
): Promise<PengaturanActionResult> {
  try {
    const { userId, orgId } = await requireSessionIds();
    const targetUserId = String(formData.get("targetUserId") ?? "").trim();
    const roleRaw = String(formData.get("role") ?? "").trim() as Role;

    try {
      assertInternalId("userId", targetUserId);
    } catch {
      throw new ValidationError("ID anggota tidak valid.");
    }
    if (!VALID_ROLES.has(roleRaw)) {
      throw new ValidationError("Peran anggota tidak valid.");
    }

    await updateMemberRole(userId, orgId, targetUserId, roleRaw);

    await recordAudit({
      orgId,
      userId,
      action: "org.member.role.update",
      entity: "org_membership",
      entityId: targetUserId,
      metadata: { role: roleRaw },
    });

    revalidatePath("/pengaturan");
    return { ok: true, message: "Peran anggota diperbarui." };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal memperbarui peran anggota."),
    };
  }
}

export async function removeMemberAction(
  formData: FormData,
): Promise<PengaturanActionResult> {
  try {
    const { userId, orgId } = await requireSessionIds();
    const targetUserId = String(formData.get("targetUserId") ?? "").trim();
    try {
      assertInternalId("userId", targetUserId);
    } catch {
      throw new ValidationError("ID anggota tidak valid.");
    }
    await removeMember(userId, orgId, targetUserId);
    await recordAudit({
      orgId,
      userId,
      action: "org.member.remove",
      entity: "org_membership",
      entityId: targetUserId,
    });
    revalidatePath("/pengaturan");
    return { ok: true, message: "Akses anggota telah dicabut." };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mencabut akses anggota."),
    };
  }
}

export async function toggleWaNotifyAction(
  enabled: boolean,
): Promise<PengaturanActionResult> {
  try {
    const { userId, orgId } = await requireSessionIds();
    await setOrgWaNotifyEnabled(userId, orgId, enabled);
    revalidatePath("/pengaturan");
    return {
      ok: true,
      message: enabled
        ? "Notifikasi WhatsApp HR diaktifkan."
        : "Notifikasi WhatsApp HR dinonaktifkan.",
    };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(
        error,
        "Gagal mengubah status notifikasi WhatsApp HR.",
      ),
    };
  }
}
