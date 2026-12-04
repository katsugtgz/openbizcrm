"use server";

import { runAction, type ActionResult } from "@/lib/action-gate";
import {
  addMaterial,
  completeCourse,
  createCourse,
} from "@/lib/lms/service";
import { ValidationError } from "@/lib/safe-redirect-error";

export type { ActionResult };

export async function createCourseAction(
  formData: FormData,
): Promise<ActionResult> {
  const title = String(formData.get("title") ?? "").trim();
  return runAction(
    { scope: "pelatihan", revalidate: "/pelatihan" },
    async ({ userId, orgId }) => {
      if (!title) throw new ValidationError("Judul kursus wajib diisi.");
      const course = await createCourse(userId, orgId, {
        title,
        description: String(formData.get("description") ?? "").trim() || null,
      });
      const materialTitle = String(formData.get("materialTitle") ?? "").trim();
      const materialContent = String(
        formData.get("materialContent") ?? "",
      ).trim();
      if (materialTitle && materialContent) {
        await addMaterial(userId, orgId, {
          courseId: course.id,
          title: materialTitle,
          content: materialContent,
        });
      }
    },
  );
}

export async function addMaterialAction(
  formData: FormData,
): Promise<ActionResult> {
  return runAction(
    { scope: "pelatihan", revalidate: "/pelatihan" },
    async ({ userId, orgId }) => {
      await addMaterial(userId, orgId, {
        courseId: String(formData.get("courseId") ?? ""),
        title: String(formData.get("title") ?? "").trim(),
        content: String(formData.get("content") ?? "").trim(),
      });
    },
  );
}

export async function completeCourseAction(
  formData: FormData,
): Promise<ActionResult> {
  return runAction(
    {
      scope: "pelatihan",
      // /lms juga (cubic lms/page.tsx:56): tombol "Tandai Selesai" di /lms
      // harus hilang segera setelah sukses, tanpa navigasi manual.
      revalidate: ["/pelatihan", "/lms"],
    },
    async ({ userId, orgId }) => {
      await completeCourse(
        userId,
        orgId,
        String(formData.get("courseId") ?? ""),
      );
      return { message: "Kursus ditandai selesai." };
    },
  );
}
