import { redirect } from "next/navigation";
import { GraduationCap } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import {
  listCompletions,
  listCourses,
  listMaterials,
} from "@/lib/review/service";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AddMaterialButton, NewCourseDialog } from "./course-dialog";
import { CompleteCourseButton } from "./course-controls";

export const metadata = { title: "Pelatihan" };

export const instant = false;

export default async function PelatihanPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/");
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
          {courses.map((c) => (
            <Card key={c.id}>
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <CardTitle className="text-base">{c.title}</CardTitle>
                  {doneIds.has(c.id) && (
                    <Badge variant="success" dot>
                      Selesai
                    </Badge>
                  )}
                </div>
                {c.description && (
                  <CardDescription>{c.description}</CardDescription>
                )}
              </CardHeader>
              <CardContent className="space-y-3">
                {(materialsByCourse.get(c.id) ?? []).map((m) => (
                  <details
                    key={m.id}
                    className="rounded-xl border border-border bg-muted/35 px-3.5 py-2.5 dark:bg-background/60"
                  >
                    <summary className="cursor-pointer text-sm font-medium text-foreground">
                      {m.title}
                    </summary>
                    <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">
                      {m.content}
                    </p>
                  </details>
                ))}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {!doneIds.has(c.id) && (
                    <CompleteCourseButton courseId={c.id} />
                  )}
                  <AddMaterialButton courseId={c.id} />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
