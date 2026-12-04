import type { ReviewForm, ReviewPeriod } from "@/db/schema";
import {
  hasRole,
  OrgScopeError,
  requireOrgRole,
  type Role,
} from "@/lib/org-scope";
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
  role,
  forms: preloadedForms,
  periods: preloadedPeriods,
  members: preloadedMembers,
}: {
  orgId: string;
  userId: string;
  role?: Role;
  forms?: ReviewForm[];
  periods?: ReviewPeriod[];
  members?: Awaited<ReturnType<typeof listMembers>>;
}) {
  // Agregat penilaian sensitif (rating antar-orang): admin+ saja.
  // Non-admin mengembalikan null (bukan throw di dalam <Suspense>).
  if (role !== undefined) {
    if (!hasRole(role, "admin")) return null;
  } else {
    try {
      await requireOrgRole(userId, orgId, "admin");
    } catch (error) {
      if (error instanceof OrgScopeError && error.code === "INSUFFICIENT_ROLE") {
        return null;
      }
      throw error;
    }
  }

  const [periods, members, forms] = await Promise.all([
    preloadedPeriods ?? listPeriods(orgId),
    preloadedMembers ?? listMembers(userId, orgId),
    preloadedForms ?? listForms(orgId),
  ]);
  const nameById = new Map(
    members.map((m) => [m.user.id, m.user.name ?? m.user.email]),
  );
  const numericKeysByPeriod = new Map(
    forms.map((f) => [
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
            numericKeysByPeriod.get(p.formId),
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
