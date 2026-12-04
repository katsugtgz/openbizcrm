import Link from "next/link";
import { BookOpen } from "lucide-react";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import {
  listCompletions,
  listCoursesWithMaterials,
} from "@/lib/lms/service";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { CourseCard } from "@/components/lms/course-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CompleteCourseButton } from "@/app/(app)/pelatihan/course-controls";

export const metadata = { title: "LMS" };

/** Alias LMS /lms -> konten pelatihan (kursus + penyelesaian belajar). */
export const instant = false;

export default async function LmsPage() {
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
        title="LMS"
        description="Katalog kursus pembelajaran mandiri dan status penyelesaian Anda."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/pelatihan">Kelola di Pelatihan</Link>
          </Button>
        }
      />
      {courses.length === 0 ? (
        <Card>
          <CardContent className="pt-5">
            <EmptyState
              icon={BookOpen}
              title="Belum ada kursus"
              description="Kursus yang dibuat di halaman Pelatihan akan muncul di sini untuk diakses pembelajar."
              action={
                <Button asChild size="sm">
                  <Link href="/pelatihan">Buka Pelatihan</Link>
                </Button>
              }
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
                actions={!done && <CompleteCourseButton courseId={c.id} />}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
