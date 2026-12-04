/**
 * Auth boundary: WorkOS session IDs -> internal database UUIDs.
 *
 * session.userId is a WorkOS "user_…" id and session.organizationId a WorkOS
 * "org_…" id. requireOrgRole and every repo accept INTERNAL users.id /
 * organizations.id UUIDs only (UUIDContractError otherwise). Every server
 * component and server action MUST resolve here before touching org-scoped
 * guards or repos.
 *
 * Mapping:
 * - user: users.workos_user_id = session.id (fake mode signs in with the
 *   seeded workos ids "seed-owner-1" etc., so the same lookup covers both
 *   adapters).
 * - org: AuthKit session carries the WorkOS org id -> organizations.
 *   workos_org_id. Fake sessions carry none -> fall back to the user's
 *   currentOrgId (seed/dev flow).
 *
 * Contract:
 * - Fake mode (AUTH_FAKE=1 or WorkOS unconfigured) NEVER provisions: an
 *   unknown session id resolves null and dev/tests rely strictly on the seed.
 * - AuthKit mode auto-provisions on first login: internal user row, and when
 *   the session carries an org id also the organization row (name/slug fall
 *   back to the WorkOS org id), a 'member' membership and currentOrgId. The
 *   whole provisioning runs in one transaction and any failure resolves
 *   null — a broken provisioning path can never block sign-in.
 * - A resolved orgId always implies a local orgMemberships row: the WorkOS
 *   org mapping alone is not authorization. Callers still run requireOrgRole
 *   for role checks; bare membership is guaranteed here.
 *
 * Returns null when the user or org is not (and cannot be) provisioned —
 * callers redirect (pages) or throw (actions).
 */
import { randomUUID } from "crypto";
import { cache } from "react";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { organizations, orgMemberships, users } from "@/db/schema";
import type { SessionUser } from "./types";
import { getUserByWorkosId } from "@/lib/repos/user-repo";
import { ACTIVE_ORG_COOKIE } from "./config";
import { fakeSessionActive } from "./index";

const ACTIVE_ORG_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function readActiveOrgCookie(): Promise<string | null> {
  try {
    const { cookies } = await import("next/headers");
    const raw = (await cookies()).get(ACTIVE_ORG_COOKIE)?.value;
    if (!raw || !ACTIVE_ORG_UUID_RE.test(raw)) return null;
    return raw;
  } catch {
    return null;
  }
}

export interface ResolvedIds {
  /** Internal users.id UUID — pass to requireOrgRole / repos. */
  userId: string;
  /** Internal organizations.id UUID — pass to requireOrgRole / repos. */
  orgId: string;
}

/**
 * First-login provisioning for AuthKit users unknown to the database.
 * Upserts the internal user; when the session carries a WorkOS org id, also
 * upserts the organization, a 'member' membership and currentOrgId.
 * Swallows every error into null so login never breaks on provisioning.
 */
async function provision(
  user: SessionUser,
): Promise<{ userId: string; orgId: string | null } | null> {
  try {
    return await db.transaction(async (tx) => {
      const name =
        [user.firstName, user.lastName].filter(Boolean).join(" ") || null;
      let [dbUser] = await tx
        .insert(users)
        .values({
          workosUserId: user.id,
          email: user.email,
          name,
          // Session tanpa org: tandai user-only supaya login BERIKUTNYA yang
          // membawa organizationId bisa melengkapi provisioning (cubic P1
          // ids:128 — gate permanen).
          needsOrg: !user.organizationId,
        })
        .onConflictDoNothing()
        .returning();
      if (!dbUser) {
        // Conflict (email taken by another workos id, or raced insert):
        // re-read by workos id only — never adopt a mismatched email row.
        [dbUser] = await tx
          .select()
          .from(users)
          .where(eq(users.workosUserId, user.id))
          .limit(1);
      }
      if (!dbUser) return null;

      let orgId: string | null = null;
      if (user.organizationId) {
        // Pre-create lookup: org sudah termap WorkOS → pakai langsung tanpa
        // insert. Insert di bawah membatasi onConflictDoNothing ke
        // workos_org_id SAJA (cubic P1 ids:71): konflik slug — org lain
        // kebetulan memakai WorkOS org id ini sebagai slug — tidak boleh
        // ditelan diam-diam, karena itu meng-commit user tanpa org
        // (needsOrg=false) dan login berikutnya kehilangan path retry.
        // Sebaliknya slug collision memakai slug unik bersufiks: tanpa ini
        // insert melempar pada SETIAP login (denial permanen sampai admin
        // mengganti slug penabrak). Sufiks acak membuat sisa race (dua
        // insert konkuren) self-healing pada retry login berikutnya.
        let [org] = await tx
          .select()
          .from(organizations)
          .where(eq(organizations.workosOrgId, user.organizationId))
          .limit(1);
        if (!org) {
          let slug = user.organizationId;
          const [slugOwner] = await tx
            .select({ id: organizations.id })
            .from(organizations)
            .where(eq(organizations.slug, slug))
            .limit(1);
          if (slugOwner) {
            slug = `${user.organizationId}-${randomUUID().slice(0, 8)}`;
          }
          [org] = await tx
            .insert(organizations)
            .values({
              // WorkOS gives us only the org id here; id doubles as name and
              // slug fallback until renamed manually.
              name: user.organizationId,
              slug,
              workosOrgId: user.organizationId,
            })
            .onConflictDoNothing({ target: organizations.workosOrgId })
            .returning();
        }
        if (!org) {
          [org] = await tx
            .select()
            .from(organizations)
            .where(eq(organizations.workosOrgId, user.organizationId))
            .limit(1);
        }
        if (org) {
          // Provisioned users are plain members, never owners.
          await tx
            .insert(orgMemberships)
            .values({ orgId: org.id, userId: dbUser.id, role: "member" })
            .onConflictDoNothing({
              target: [orgMemberships.orgId, orgMemberships.userId],
            });
          // H5: If an existing membership was soft-revoked while needsOrg was
          // still true, onConflictDoNothing preserves revokedAt — never grant
          // access on a revoked membership.
          const [activeMembership] = await tx
            .select({ id: orgMemberships.id })
            .from(orgMemberships)
            .where(
              and(
                eq(orgMemberships.orgId, org.id),
                eq(orgMemberships.userId, dbUser.id),
                isNull(orgMemberships.revokedAt),
              ),
            )
            .limit(1);
          if (activeMembership) {
            orgId = org.id;
            // Org lengkap (insert baru atau retry dua-fase): bersihkan penanda
            // user-only, retry tidak perlu lagi.
            await tx
              .update(users)
              .set({ needsOrg: false })
              .where(eq(users.id, dbUser.id));
            if (!dbUser.currentOrgId) {
              await tx
                .update(users)
                .set({ currentOrgId: org.id })
                .where(eq(users.id, dbUser.id));
            }
          }
        }
      }
      return { userId: dbUser.id, orgId };
    });
  } catch (e) {
    // Never log the raw error: PG details embed attempted values (email,
    // ids). Name + code are enough to triage provisioning failures.
    const code =
      (e as { code?: unknown } | null)?.code ??
      (e as { cause?: { code?: unknown } } | null)?.cause?.code ??
      "unknown";
    const name = e instanceof Error ? e.name : typeof e;
    console.error(`[ids.provision] failed (${name} code=${String(code)})`);
    return null;
  }
}

// Kunci cache-nya objek user dari session.getSession(), yang juga dicache,
// jadi layout dan halaman (yang masing-masing membaca sesi) berbagi hasil.
async function resolveSessionIdsOnce(
  user: SessionUser,
): Promise<ResolvedIds | null> {
  const dbUser = await getUserByWorkosId(user.id);

  // Fake mode stays strict: unknown fake session ids resolve null and tests
  // keep relying on the seed (no auto-created rows).
  if (!dbUser && !fakeSessionActive()) {
    const provisioned = await provision(user);
    if (!provisioned?.orgId) return null;
    return { userId: provisioned.userId, orgId: provisioned.orgId };
  }
  if (!dbUser) return null;

  // User-only provisioning retry (cubic P1 ids:128): user dibuat oleh sesi
  // tanpa org (needs_org=true). Login berikut yang membawa organizationId
  // melengkapi provisioning — bukan gagal permanen di cek membership.
  // AuthKit-only seperti path first-login di atas: fake mode tidak pernah
  // provisioning (kontrak modul).
  if (dbUser.needsOrg && user.organizationId && !fakeSessionActive()) {
    const provisioned = await provision(user);
    if (provisioned?.orgId) {
      return { userId: provisioned.userId, orgId: provisioned.orgId };
    }
  }

  // H1: WorkOS AuthKit session's `organizationId` is authoritative and enforces
  // WorkOS SSO/MFA/revocation. NEVER allow `ob_active_org` cookie to override
  // an authenticated WorkOS session or a session carrying `organizationId`.
  if (user.organizationId) {
    const [org] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.workosOrgId, user.organizationId))
      .limit(1);
    if (!org) return null;
    const [membership] = await db
      .select({ id: orgMemberships.id })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, org.id),
          eq(orgMemberships.userId, dbUser.id),
          isNull(orgMemberships.revokedAt),
        ),
      )
      .limit(1);
    if (!membership) return null;
    return { userId: dbUser.id, orgId: org.id };
  }

  // Cookie-based org switching is strictly gated on fake/showcase sessions (H1).
  if (fakeSessionActive()) {
    const activeOrgCookie = await readActiveOrgCookie();
    if (activeOrgCookie) {
      const [cookieMembership] = await db
        .select({ orgId: orgMemberships.orgId })
        .from(orgMemberships)
        .where(
          and(
            eq(orgMemberships.orgId, activeOrgCookie),
            eq(orgMemberships.userId, dbUser.id),
            isNull(orgMemberships.revokedAt),
          ),
        )
        .limit(1);
      if (cookieMembership) {
        return { userId: dbUser.id, orgId: cookieMembership.orgId };
      }
    }
  }

  // H1: In WorkOS AuthKit mode (!fakeSessionActive()), an org-less WorkOS
  // session (user.organizationId absent) must NEVER fall back into a
  // WorkOS-linked org (workosOrgId IS NOT NULL) — doing so would bypass
  // WorkOS org SSO/MFA/revocation. Only unlinked local orgs (or fake mode)
  // may resolve via currentOrgId / fallbackMembership.
  const isFake = fakeSessionActive();

  if (dbUser.currentOrgId) {
    const [membership] = isFake
      ? await db
          .select({ id: orgMemberships.id })
          .from(orgMemberships)
          .where(
            and(
              eq(orgMemberships.orgId, dbUser.currentOrgId),
              eq(orgMemberships.userId, dbUser.id),
              isNull(orgMemberships.revokedAt),
            ),
          )
          .limit(1)
      : await db
          .select({ id: orgMemberships.id })
          .from(orgMemberships)
          .innerJoin(organizations, eq(organizations.id, orgMemberships.orgId))
          .where(
            and(
              eq(orgMemberships.orgId, dbUser.currentOrgId),
              eq(orgMemberships.userId, dbUser.id),
              isNull(orgMemberships.revokedAt),
              isNull(organizations.workosOrgId),
            ),
          )
          .limit(1);
    if (membership) {
      return { userId: dbUser.id, orgId: dbUser.currentOrgId };
    }
  }

  // M1: If currentOrgId is null or its membership was removed/revoked, fall
  // back to another eligible active membership so a multi-org user is never
  // permanently locked out.
  const fallbackConds = [
    eq(orgMemberships.userId, dbUser.id),
    isNull(orgMemberships.revokedAt),
  ];
  if (!isFake) {
    fallbackConds.push(isNull(organizations.workosOrgId));
  }
  const [fallbackMembership] = await db
    .select({ orgId: orgMemberships.orgId })
    .from(orgMemberships)
    .innerJoin(organizations, eq(organizations.id, orgMemberships.orgId))
    .where(and(...fallbackConds))
    .orderBy(asc(organizations.name), asc(orgMemberships.id))
    .limit(1);
  if (!fallbackMembership) return null;

  return { userId: dbUser.id, orgId: fallbackMembership.orgId };
}

// Memo per render; the key is the session user object (see resolveSessionIds).
const sessionReads = cache(
  () => new Map<SessionUser, Promise<ResolvedIds | null>>(),
);

/**
 * One render = one read: the (app) layout and the page both call this, and
 * each caller reads the user, the org, then the membership. Outside a render
 * (server action, worker) the React cache is off: each call gets a new Map,
 * so the result and its safety are the same as for a plain function.
 *
 * Only in-flight reads and successful results are remembered. Null (e.g. the
 * user is not provisioned yet) and a transient DB error are removed from the
 * memo, so the next caller in the same render reads again. If they were
 * remembered too, one transient failure would make the whole render (layout
 * and page) swallow an error or null that could actually have recovered.
 */
export async function resolveSessionIds(
  user: SessionUser,
): Promise<ResolvedIds | null> {
  const reads = sessionReads();
  let read = reads.get(user);
  if (!read) {
    read = resolveSessionIdsOnce(user).then(
      (ids) => {
        if (!ids) reads.delete(user);
        return ids;
      },
      (error: unknown) => {
        reads.delete(user);
        throw error;
      },
    );
    reads.set(user, read);
  }
  return read;
}
