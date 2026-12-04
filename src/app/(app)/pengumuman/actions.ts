"use server";

import { runAction, type ActionResult } from "@/lib/action-gate";
import { createAnnouncement } from "@/lib/announcements/service";
import { ValidationError } from "@/lib/safe-redirect-error";

export type { ActionResult };

export async function createAnnouncementAction(
  formData: FormData,
): Promise<ActionResult> {
  const title = String(formData.get("title") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  return runAction(
    { scope: "pengumuman", revalidate: "/pengumuman" },
    async ({ userId, orgId }) => {
      if (!title || !body) {
        throw new ValidationError("Judul dan isi pengumuman wajib diisi.");
      }
      await createAnnouncement(userId, orgId, { title, body });
    },
  );
}
