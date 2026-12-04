import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { announcements } from "@/db/schema";
import { requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";

/** Buat pengumuman internal organisasi (khusus admin/owner). */
export async function createAnnouncement(
  userId: string,
  orgId: string,
  input: { title: string; body: string },
) {
  await requireOrgRole(userId, orgId, "admin");
  const [row] = await db
    .insert(announcements)
    .values({ orgId, title: input.title, body: input.body, createdBy: userId })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "announcement.create",
    entity: "announcement",
    entityId: row.id,
  });
  return row;
}

/** Daftar pengumuman organisasi, urut terbaru (opsional dibatasi limit). */
export async function listAnnouncements(
  orgId: string,
  opts?: { limit?: number },
) {
  const query = db
    .select()
    .from(announcements)
    .where(eq(announcements.orgId, orgId))
    .orderBy(desc(announcements.createdAt));
  // Without a limit: the whole history, as before this option existed.
  return opts?.limit === undefined ? query : query.limit(opts.limit);
}
