import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";

/**
 * Course card with the list of its materials. Shared by /lms (learners) and
 * /pelatihan (management), so display and accessibility fixes only need
 * to be made in one place.
 */
export function CourseCard({
  course,
  materials,
  done,
  actions,
}: {
  course: { title: string; description: string | null };
  materials: { id: string; title: string; content: string }[];
  /** The course has been marked complete by the user viewing the page. */
  done: boolean;
  /** Button below the materials, e.g. mark complete or add material. */
  actions?: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          {/* CardTitle renders a div, so the title is a real heading here with
              the same classes; the page title above is the h1. */}
          <h2 className="font-heading text-base leading-snug font-semibold tracking-tight text-card-foreground">
            {course.title}
          </h2>
          {done && (
            <Badge variant="success" dot>
              Selesai
            </Badge>
          )}
        </div>
        {course.description && (
          <CardDescription>{course.description}</CardDescription>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {materials.map((m) => (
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
        {actions}
      </CardContent>
    </Card>
  );
}
