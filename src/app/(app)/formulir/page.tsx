import Link from "next/link";
import { redirect } from "next/navigation";
import { FileSpreadsheet } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { listForms } from "@/lib/review/service";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Formulir" };

const STATUS_LABEL: Record<string, string> = {
  draft: "Draf",
  active: "Aktif",
  closed: "Ditutup",
};

/**
 * Admin semua form penilaian org: definisi field, status publish, dan
 * tautan publik /r/<slug>. Manajemen (buat/publish/tutup) tetap di /penilaian.
 */
export const instant = false;

export default async function FormulirPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  await requireOrgRole(ids.userId, ids.orgId, "member");
  const forms = await listForms(ids.orgId);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Ruang Kerja"
        title="Formulir"
        description="Semua formulir penilaian organisasi dan tautan publiknya."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/penilaian">Kelola di Penilaian 360</Link>
          </Button>
        }
      />
      {forms.length === 0 ? (
        <Card>
          <CardContent className="pt-5">
            <EmptyState
              icon={FileSpreadsheet}
              title="Belum ada formulir"
              description="Buat formulir penilaian di halaman Penilaian 360 untuk melihat daftar dan tautan publiknya di sini."
              action={
                <Button asChild size="sm">
                  <Link href="/penilaian">Buka Penilaian 360</Link>
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {forms.map((f) => {
            const statusVariant =
              f.status === "active"
                ? "success"
                : f.status === "closed"
                  ? "neutral"
                  : "warning";
            return (
              <Card key={f.id}>
                <CardHeader className="flex flex-row items-center justify-between gap-3">
                  <div className="min-w-0">
                    <CardTitle className="text-base">{f.title}</CardTitle>
                    <CardDescription className="truncate">
                      {f.description ?? "Tanpa deskripsi"} · {f.fields.length}{" "}
                      pertanyaan
                    </CardDescription>
                  </div>
                  <Badge variant={statusVariant} dot>
                    {STATUS_LABEL[f.status] ?? f.status}
                  </Badge>
                </CardHeader>
                <CardContent className="flex flex-wrap items-center justify-between gap-3">
                  {f.slug && f.status === "active" ? (
                    <Link
                      href={`/r/${f.slug}`}
                      className="rounded-md border border-border bg-muted/60 px-2 py-0.5 font-mono text-xs text-foreground underline-offset-4 hover:underline"
                      title="Buka tautan formulir publik (/r/<slug>) — pengisian butuh token penilai (?a=assignmentId)"
                    >
                      /r/{f.slug}
                    </Link>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      Tautan publik muncul setelah publish.
                    </span>
                  )}
                  <Button asChild size="sm" variant="outline">
                    <Link href="/penilaian">Kelola di Penilaian</Link>
                  </Button>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
