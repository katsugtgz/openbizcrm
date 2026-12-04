import { requireOrgRole } from "@/lib/org-scope";
import { listMembers } from "@/lib/repos/member-repo";
import {
  listForms,
  listPeriods,
  listResponsesForPeriod,
} from "@/lib/review/service";
import { aggregate360, type Agg360Entry } from "@/lib/review/aggregate";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/**
 * Tampilan agregat per reviewee (admin): rata-rata 360 dihitung dari
 * respons langsung (bukan menunggu closePeriod), per periode terbuka.
 */
export async function AggregateSection({
  orgId,
  userId,
}: {
  orgId: string;
  userId: string;
}) {
  // Agregat penilaian sensitif (rating antar-orang): admin+ saja.
  await requireOrgRole(userId, orgId, "admin");
  const [periods, members] = await Promise.all([
    listPeriods(orgId),
    listMembers(userId, orgId),
  ]);
  const nameById = new Map(
    members.map((m) => [m.user.id, m.user.name ?? m.user.email]),
  );
  const numericKeysByPeriod = new Map(
    (await listForms(orgId)).map((f) => [
      f.id,
      new Set(f.fields.filter((x) => x.type === "number").map((x) => x.key)),
    ]),
  );

  const active = periods.filter((p) => p.status !== "draft");
  // Respons tiap periode dibaca sekaligus (bacaan independen) sebelum render.
  const responses = await Promise.all(
    active.map((p) => listResponsesForPeriod(orgId, p.id)),
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Agregat per Reviewee (Admin)</CardTitle>
        <CardDescription>
          Rekap rata-rata penilaian per orang, dihitung dari respons masuk.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {active.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Belum ada periode penilaian.
          </p>
        )}
        {active.map((p, i) => {
          const rows = responses[i];
          const agg: Map<string, Agg360Entry> = aggregate360(
            rows.map((r) => ({
              revieweeUserId: r.assignment.revieweeUserId,
              answers: r.response.answers,
            })),
            numericKeysByPeriod.get(p.formId) ?? new Set(),
          );
          return (
            <div key={p.id} className="rounded-md border p-3">
              <p className="text-sm font-medium">{p.title}</p>
              {agg.size === 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Belum ada respons.
                </p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {[...agg.entries()].map(([reviewee, e]) => (
                    <li
                      key={reviewee}
                      className="flex items-center justify-between text-xs tabular-nums"
                    >
                      <span className="truncate">
                        {nameById.get(reviewee) ?? reviewee.slice(0, 8) + "…"}
                      </span>
                      <span>
                        rata-rata {e.average} ({e.count} penilai)
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
