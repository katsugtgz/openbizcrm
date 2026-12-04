import { redirect } from "next/navigation";
import { GraduationCap } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
// TODO(wave-2): switch to listCoursesWithMaterials + listCompletions from "@/lib/lms/service" when updating src/__tests__/batch6-ui-a11y.test.tsx
import {
  listCompletions,
  listCourses,
  listMaterials,
} from "@/lib/review/service";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { CourseCard } from "@/components/lms/course-card";
import { Card, CardContent } from "@/components/ui/card";
import { AddMaterialButton, NewCourseDialog } from "./course-dialog";
import { CompleteCourseButton } from "./course-controls";

export const metadata = { title: "Pelatihan" };

export const instant = false;

export default async function PelatihanPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  await requireOrgRole(ids.userId, ids.orgId, "member");
  const [courses, completions] = await Promise.all([
    listCourses(ids.orgId),
    listCompletions(ids.orgId, ids.userId),
  ]);
  const doneIds = new Set(completions.map((c) => c.courseId));
  // Materi per kursus (cubic pelatihan/page.tsx:53): tanpa ini materi yang
  // dibuat saat pembuatan kursus tidak pernah terlihat pembelajar.
  const materialsByCourse = new Map(
    await Promise.all(
      courses.map(
        async (c) => [c.id, await listMaterials(ids.orgId, c.id)] as const,
      ),
    ),
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="SDM & Tim"
        title="Pelatihan"
        description="Kursus internal, materi pembelajaran, dan pelacakan penyelesaian tim."
        actions={<NewCourseDialog />}
      />
      {courses.length === 0 ? (
        <Card>
          <CardContent className="pt-5">
            <EmptyState
              icon={GraduationCap}
              title="Belum ada kursus"
              description="Buat kursus pelatihan internal pertama untuk dibagikan kepada seluruh anggota tim."
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {courses.map((c) => {
            const done = doneIds.has(c.id);
            return (
              <CourseCard
                key={c.id}
                course={c}
                materials={materialsByCourse.get(c.id) ?? []}
                done={done}
                actions={
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {!done && <CompleteCourseButton courseId={c.id} />}
                    <AddMaterialButton courseId={c.id} />
                  </div>
                }
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
