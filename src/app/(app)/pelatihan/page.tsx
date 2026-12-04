import { GraduationCap } from "lucide-react";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import {
  listCompletions,
  listCoursesWithMaterials,
} from "@/lib/lms/service";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { CourseCard } from "@/components/lms/course-card";
import { Card, CardContent } from "@/components/ui/card";
import { AddMaterialButton, NewCourseDialog } from "./course-dialog";
import { CompleteCourseButton } from "./course-controls";

export const metadata = { title: "Pelatihan" };

export const instant = false;

export default async function PelatihanPage() {
  const { userId, orgId } = await requireWorkspaceSession("member");
  const [courses, completions] = await Promise.all([
    listCoursesWithMaterials(orgId),
    listCompletions(orgId, userId),
  ]);
  const doneIds = new Set(completions.map((c) => c.courseId));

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
                materials={c.materials}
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
