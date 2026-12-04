"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { session } from "@/lib/auth";
import { ACTIVE_ORG_COOKIE } from "@/lib/auth/config";
import { assertInternalId, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { getUserByWorkosId, updateUser } from "@/lib/repos/user-repo";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";

export type SwitchOrgResult =
  { ok: true; orgId: string } | { ok: false; error: string };

/**
 * Switches the authenticated user's active organization after verifying UUID
 * format and local org_memberships authorization. Persists both in
 * users.currentOrgId and the httpOnly ob_active_org cookie.
 */
export async function switchOrgAction(
  formData: FormData,
): Promise<SwitchOrgResult> {
  try {
    const user = await session.getSession();
    if (!user) {
      return {
        ok: false,
        error: "Sesi tidak ditemukan. Silakan masuk kembali.",
      };
    }

    const rawOrgId = String(formData.get("orgId") ?? "").trim();
    if (!rawOrgId) {
      throw new ValidationError("Organisasi wajib dipilih.");
    }
    try {
      assertInternalId("orgId", rawOrgId);
    } catch {
      throw new ValidationError("ID organisasi tidak valid.");
    }

    const dbUser = await getUserByWorkosId(user.id);
    if (!dbUser) {
      return { ok: false, error: "Akun pengguna tidak ditemukan." };
    }

    await requireOrgRole(dbUser.id, rawOrgId, "member");

    await updateUser(dbUser.id, { currentOrgId: rawOrgId });
    (await cookies()).set(ACTIVE_ORG_COOKIE, rawOrgId, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
    });

    await recordAudit({
      orgId: rawOrgId,
      userId: dbUser.id,
      action: "org.switch",
      entity: "organization",
      entityId: rawOrgId,
    });

    revalidatePath("/", "layout");
    return { ok: true, orgId: rawOrgId };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mengganti organisasi."),
    };
  }
}
