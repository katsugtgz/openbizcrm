import Link from "next/link";
import { redirect } from "next/navigation";
import { BookOpen } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CompleteCourseButton } from "@/app/(app)/pelatihan/course-controls";

export const metadata = { title: "LMS" };

/** Alias LMS /lms -> konten pelatihan (kursus + penyelesaian belajar). */
export const instant = false;

export default async function LmsPage() {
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
  // Materi per kursus (cubic lms/page.tsx:5): konten kursus terlihat pembelajar.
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
                materials={materialsByCourse.get(c.id) ?? []}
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
