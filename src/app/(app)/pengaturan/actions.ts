"use server";

import { revalidatePath } from "next/cache";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { assertInternalId, requireOrgRole, type Role } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { createBranch } from "@/lib/repos/branch-repo";
import {
  addMember,
  getMembership,
  updateMemberRole,
} from "@/lib/repos/member-repo";
import { setOrgWaNotifyEnabled, updateOrg } from "@/lib/repos/org-repo";
import { getUserByEmail } from "@/lib/repos/user-repo";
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

    // Authorize BEFORE looking up user/membership so members cannot probe
    // registered emails or org membership.
    await requireOrgRole(
      userId,
      orgId,
      roleRaw === "owner" ? "owner" : "admin",
    );

    const targetUser = await getUserByEmail(email);
    if (!targetUser) {
      throw new ValidationError(
        "Pengguna dengan email tersebut belum terdaftar di OpenBizCRM.",
      );
    }

    const existing = await getMembership(orgId, targetUser.id);
    if (existing) {
      throw new ValidationError(
        "Pengguna tersebut sudah menjadi anggota organisasi ini.",
      );
    }

    try {
      await addMember(userId, orgId, targetUser.id, roleRaw);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ValidationError(
          "Pengguna sudah terdaftar sebagai anggota organisasi ini.",
        );
      }
      throw err;
    }

    await recordAudit({
      orgId,
      userId,
      action: "org.member.add",
      entity: "org_membership",
      entityId: targetUser.id,
      metadata: { email, role: roleRaw },
    });

    revalidatePath("/pengaturan");
    return { ok: true, message: `${email} ditambahkan sebagai ${roleRaw}.` };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menambahkan anggota."),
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
