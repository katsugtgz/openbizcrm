"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { fakeSessionActive, session } from "@/lib/auth";
import { ACTIVE_ORG_COOKIE } from "@/lib/auth/config";
import { assertInternalId, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { getOrg } from "@/lib/repos/org-repo";
import { getUserByWorkosId, updateUser } from "@/lib/repos/user-repo";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";

export type SwitchOrgResult =
  | { ok: true; orgId: string; redirectUrl?: string }
  | { ok: false; error: string };

/**
 * Extract external AuthKit redirect URL from Next.js NEXT_REDIRECT digest.
 * Matches Next.js `redirect-error.js` format `NEXT_REDIRECT;<type>;<url>;<status>;`
 * using `parts.slice(2, -2).join(";")` so URLs containing `;` are not truncated.
 */
function extractExternalRedirectUrl(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("digest" in error)) {
    return null;
  }
  const digest = (error as { digest?: unknown }).digest;
  if (typeof digest !== "string" || !digest.startsWith("NEXT_REDIRECT;")) {
    return null;
  }
  const parts = digest.split(";");
  if (parts.length < 5) return null;
  const [code, type] = parts;
  if (code !== "NEXT_REDIRECT" || (type !== "replace" && type !== "push")) {
    return null;
  }
  const status = Number(parts.at(-2));
  if (!Number.isInteger(status) || status < 300 || status >= 400) return null;
  const url = parts.slice(2, -2).join(";");
  if (url && /^https?:\/\//i.test(url)) return url;
  return null;
}

/**
 * Switches the authenticated user's active organization after verifying UUID
 * format and active local org_memberships authorization.
 * - In WorkOS AuthKit mode (H1): delegates to AuthKit `switchToOrganization`
 *   so WorkOS enforces target-org SSO, MFA, and revocation; never sets the
 *   local `ob_active_org` cookie to bypass WorkOS.
 * - In fake/showcase mode: persists in `users.currentOrgId` and `ob_active_org`.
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

    if (!fakeSessionActive()) {
      const targetOrg = await getOrg(rawOrgId);
      if (!targetOrg?.workosOrgId) {
        return {
          ok: false,
          error:
            "Organisasi tujuan belum tertaut ke WorkOS SSO sehingga tidak dapat dialihkan.",
        };
      }
      const { switchToOrganization } =
        await import("@workos-inc/authkit-nextjs");
      try {
        await switchToOrganization(targetOrg.workosOrgId, {
          revalidationStrategy: "none",
        });
      } catch (err) {
        const externalUrl = extractExternalRedirectUrl(err);
        if (externalUrl) {
          // SSO/MFA challenge required by WorkOS: let the client perform a
          // top-level browser navigation to avoid Server Action CORS failure.
          return { ok: true, orgId: rawOrgId, redirectUrl: externalUrl };
        }
        throw err;
      }
      await updateUser(dbUser.id, { currentOrgId: rawOrgId });
      try {
        (await cookies()).delete(ACTIVE_ORG_COOKIE);
      } catch {
        // Ignore outside request cookie context.
      }
    } else {
      await updateUser(dbUser.id, { currentOrgId: rawOrgId });
      (await cookies()).set(ACTIVE_ORG_COOKIE, rawOrgId, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
      });
    }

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
