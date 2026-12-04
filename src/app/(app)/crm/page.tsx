import { Suspense } from "react";
import Link from "next/link";
import { Building2 } from "lucide-react";
import { cn } from "cn";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import {
  CRM_LIST_DEFAULT_LIMIT,
  listCompanies,
} from "@/lib/repos/crm-repo";
import {
  countDealsByCompany,
  getOrCreateDefaultPipeline,
  listDeals,
} from "@/lib/deals/service";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { DealBoard } from "./deal-board";
import { NewDealDialog } from "./new-deal-dialog";

export const metadata = { title: "CRM" };

async function Board({
  orgId,
  userId,
  companyId,
}: {
  orgId: string;
  userId: string;
  companyId?: string;
}) {
  await requireOrgRole(userId, orgId, "member");
  // Chip counts come from the aggregate over the whole org (no 500-row cap
  // as in listDeals); both reads need only orgId, so they run together.
  // Probe +1 (same pattern as the deals read below): exactly the limit
  // means the list is complete.
  const [companyRows, dealCountByCompany] = await Promise.all([
    listCompanies(orgId, CRM_LIST_DEFAULT_LIMIT + 1),
    countDealsByCompany(orgId),
  ]);
  const companiesTruncated = companyRows.length > CRM_LIST_DEFAULT_LIMIT;
  const companies = companyRows.slice(0, CRM_LIST_DEFAULT_LIMIT);
  if (companies.length === 0) {
    return (
      <Card>
        <CardContent className="pt-5">
          <EmptyState
            icon={Building2}
            title="Belum ada perusahaan"
            description="Tambahkan perusahaan di menu Perusahaan sebelum membuat deal pada papan pipeline."
            action={
              <Button asChild size="sm">
                <Link href="/crm/perusahaan">Kelola Perusahaan</Link>
              </Button>
            }
          />
        </CardContent>
      </Card>
    );
  }

  const companyWithDeals = companies.find(
    (c) => (dealCountByCompany.get(c.id) ?? 0) > 0,
  );
  const activeCompanyId =
    companyId && companies.some((c) => c.id === companyId)
      ? companyId
      : (companyWithDeals?.id ?? companies[0].id);
  const { pipeline, stages } = await getOrCreateDefaultPipeline(
    orgId,
    activeCompanyId,
    { userId },
  );
  // Probe +1 (same pattern as crm/perusahaan): exactly 500 = complete.
  // The chips above count every deal; the board cards are capped at
  // 500 rows.
  const rows = await listDeals(orgId, pipeline.id, CRM_LIST_DEFAULT_LIMIT + 1);
  const dealsTruncated = rows.length > CRM_LIST_DEFAULT_LIMIT;
  const deals = rows.slice(0, CRM_LIST_DEFAULT_LIMIT);
  const companyName = new Map(companies.map((c) => [c.id, c.name]));
  const boardDeals = deals.map((d) => ({
    ...d,
    companyName: companyName.get(d.companyId) ?? "-",
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Perusahaan
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {companies.map((c) => {
              const selected = c.id === activeCompanyId;
              const count = dealCountByCompany.get(c.id) ?? 0;
              return (
                <Link
                  key={c.id}
                  href={`/crm?company=${c.id}`}
                  aria-current={selected ? "true" : undefined}
                  className={cn(
                    "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background sm:min-h-0",
                    selected
                      ? "border-status-info-border bg-brand-muted font-semibold text-brand-muted-foreground shadow-2xs"
                      : "border-border bg-card text-muted-foreground hover:border-border-strong hover:text-foreground",
                  )}
                >
                  <span>{c.name}</span>
                  <span className="tabular-nums">({count})</span>
                </Link>
              );
            })}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Seret gagang kartu antar kolom · Tahap akhir menandai deal menang atau
          kalah
        </p>
      </div>

      {companiesTruncated && (
        <p className="text-xs text-muted-foreground">
          Menampilkan {CRM_LIST_DEFAULT_LIMIT} perusahaan pertama (batas baca) —
          paginasi menyusul.
        </p>
      )}

      {dealsTruncated && (
        <p className="text-xs text-muted-foreground">
          Menampilkan {CRM_LIST_DEFAULT_LIMIT} deal pertama (batas baca) —
          paginasi menyusul.
        </p>
      )}

      <DealBoard stages={stages} deals={boardDeals} />
    </div>
  );
}

function BoardSkeleton() {
  return (
    <div className="flex gap-2.5 overflow-hidden">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div
          key={i}
          className="min-w-[232px] flex-1 space-y-2.5 rounded-2xl border border-border bg-muted/40 p-3 xl:min-w-[178px]"
        >
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      ))}
    </div>
  );
}

export const instant = false;

export default async function CrmPage({
  searchParams,
}: {
  searchParams: Promise<{ company?: string }>;
}) {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids!;
  const sp = await searchParams;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Operasi & Penjualan"
        title="CRM"
        description="Kelola peluang penjualan perusahaan secara visual pada papan pipeline."
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/crm/perusahaan">
                <Building2 className="size-3.5" aria-hidden="true" />
                Perusahaan &amp; Kontak
              </Link>
            </Button>
            <Suspense fallback={null}>
              <CompaniesGate orgId={orgId} userId={userId} />
            </Suspense>
          </>
        }
      />
      <Suspense fallback={<BoardSkeleton />}>
        <Board orgId={orgId} userId={userId} companyId={sp.company} />
      </Suspense>
    </div>
  );
}

async function CompaniesGate({
  orgId,
  userId,
}: {
  orgId: string;
  userId: string;
}) {
  await requireOrgRole(userId, orgId, "member");
  // Same cap as the board chips; the board shows the truncation notice.
  const rows = await listCompanies(orgId, CRM_LIST_DEFAULT_LIMIT + 1);
  return (
    <NewDealDialog
      companies={rows
        .slice(0, CRM_LIST_DEFAULT_LIMIT)
        .map((c) => ({ id: c.id, name: c.name }))}
    />
  );
}
