import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/**
 * Kartu kursus beserta daftar materinya. Dipakai bersama oleh /lms (pembelajar)
 * dan /pelatihan (pengelolaan), jadi perbaikan tampilan dan aksesibilitasnya
 * cukup dilakukan di satu tempat.
 */
export function CourseCard({
  course,
  materials,
  done,
  actions,
}: {
  course: { title: string; description: string | null };
  materials: { id: string; title: string; content: string }[];
  /** Kursus sudah ditandai selesai oleh pengguna yang membuka halaman. */
  done: boolean;
  /** Tombol di bawah materi, mis. tandai selesai atau tambah materi. */
  actions?: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-base">{course.title}</CardTitle>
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
