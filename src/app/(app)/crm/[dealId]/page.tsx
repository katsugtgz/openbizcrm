import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { isUuid } from "@/app/api/_lib/guards";
import {
  getDeal,
  getCompany,
  listActivities,
  listContacts,
  listStages,
} from "@/lib/repos/crm-repo";
import { listAuditLogsByEntity } from "@/lib/repos/audit-repo";
import { formatIDR } from "@/lib/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ActivityForm,
  DealActions,
  DeleteDealButton,
  EditDealForm,
} from "./deal-actions";
import { QUOT_LABEL } from "@/lib/deals/labels";

export const metadata = { title: "Detail Deal" };

const TYPE_LABEL: Record<string, string> = {
  call: "Telepon",
  meeting: "Meeting",
  task: "Tugas",
  note: "Catatan",
};

const STATUS_VARIANT: Record<string, "warning" | "success" | "destructive"> = {
  open: "warning",
  won: "success",
  lost: "destructive",
};

const STATUS_LABEL: Record<string, string> = {
  open: "Terbuka",
  won: "Menang",
  lost: "Kalah",
};

const HISTORY_LABEL: Record<string, string> = {
  "crm.deal.create": "Deal dibuat",
  "crm.deal.update": "Deal diubah",
  "crm.deal.move": "Pindah tahap",
  "crm.deal.won": "Close Won",
  "crm.deal.lost": "Close Lost",
  "crm.deal.quotation_status": "Quotation",
};

export const instant = false;

export default async function DealDetailPage({
  params,
}: {
  params: Promise<{ dealId: string }>;
}) {
  const [{ dealId }, user] = await Promise.all([params, session.getSession()]);
  if (!user) redirect("/login");
  if (!isUuid(dealId)) notFound();
  // WorkOS session IDs -> internal UUIDs before the org-scoped reads.
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { userId, orgId } = ids;
  // Membership guard sebelum membaca deal/company/activities.
  await requireOrgRole(userId, orgId, "member");

  const deal = await getDeal(orgId, dealId);
  if (!deal) notFound();
  const [company, activities, contacts, history, stages] = await Promise.all([
    getCompany(orgId, deal.companyId),
    listActivities(orgId, dealId),
    listContacts(orgId, deal.companyId),
    listAuditLogsByEntity(userId, orgId, "crm_deal", dealId),
    listStages(orgId, deal.pipelineId),
  ]);
  const stageNameById = new Map(stages.map((s) => [s.id, s.name]));
  const currentStageName = stageNameById.get(deal.stageId);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              {deal.title}
            </h1>
            <Badge variant={STATUS_VARIANT[deal.status] ?? "neutral"} dot>
              {STATUS_LABEL[deal.status] ?? deal.status}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {company?.name ?? "-"}
            {currentStageName
              ? ` · Tahap: ${currentStageName}`
              : ""} &middot;{" "}
            <span className="tabular-nums font-medium">
              {formatIDR(deal.value)}
            </span>{" "}
            · Quotation:{" "}
            {QUOT_LABEL[deal.quotationStatus] ?? deal.quotationStatus}
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href="/crm">Kembali</Link>
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Aksi Deal</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <DealActions
            dealId={deal.id}
            quotationStatus={deal.quotationStatus}
            status={deal.status}
          />
          <p className="text-xs text-muted-foreground">
            Transisi quotation: Draf → Terkirim → Diterima/Ditolak.
          </p>
          {deal.status === "open" && (
            <>
              <EditDealForm
                deal={{
                  id: deal.id,
                  title: deal.title,
                  value: deal.value,
                  contactId: deal.contactId,
                }}
                contacts={contacts.map((c) => ({ id: c.id, name: c.name }))}
              />
              <DeleteDealButton dealId={deal.id} />
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Riwayat</CardTitle>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Belum ada riwayat tercatat.
            </p>
          ) : (
            <ul className="space-y-2">
              {history.map((h) => {
                const meta = (h.metadata ?? {}) as {
                  from?: string;
                  to?: string;
                  value?: number;
                  status?: string;
                  fromStageId?: string;
                  toStageId?: string;
                  stageId?: string;
                };
                const fromStage = meta.fromStageId
                  ? (stageNameById.get(meta.fromStageId) ?? meta.fromStageId)
                  : null;
                const toStage = meta.toStageId
                  ? (stageNameById.get(meta.toStageId) ?? meta.toStageId)
                  : null;
                const closedStage = meta.stageId
                  ? stageNameById.get(meta.stageId)
                  : null;
                const detail =
                  h.action === "crm.deal.quotation_status" && meta.to
                    ? `${QUOT_LABEL[meta.from ?? ""] ?? meta.from ?? "?"} → ${QUOT_LABEL[meta.to] ?? meta.to}${
                        typeof meta.value === "number"
                          ? ` · ${formatIDR(meta.value)}`
                          : ""
                      }`
                    : h.action === "crm.deal.move"
                      ? fromStage || toStage
                        ? `${fromStage ?? "?"} → ${toStage ?? "?"}${
                            meta.status
                              ? ` (${STATUS_LABEL[meta.status] ?? meta.status})`
                              : ""
                          }`
                        : meta.status
                          ? `status: ${STATUS_LABEL[meta.status] ?? meta.status}`
                          : null
                      : (h.action === "crm.deal.won" ||
                            h.action === "crm.deal.lost") &&
                          closedStage
                        ? `Tahap: ${closedStage}`
                        : null;
                return (
                  <li
                    key={h.id}
                    className="flex items-baseline justify-between gap-3 rounded-md border p-3"
                  >
                    <div>
                      <p className="text-sm font-medium">
                        {HISTORY_LABEL[h.action] ?? h.action}
                      </p>
                      {detail && (
                        <p className="text-xs text-muted-foreground">
                          {detail}
                        </p>
                      )}
                    </div>
                    <time
                      dateTime={h.createdAt.toISOString()}
                      className="shrink-0 text-xs text-muted-foreground"
                    >
                      {h.createdAt.toLocaleString("id-ID")}
                    </time>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Aktivitas</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <ActivityForm dealId={deal.id} />
          {activities.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Belum ada aktivitas.
            </p>
          ) : (
            <ul className="space-y-2">
              {activities.map((a) => (
                <li key={a.id} className="rounded-md border p-3">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant="secondary">
                      {TYPE_LABEL[a.type] ?? a.type}
                    </Badge>
                    <time dateTime={a.createdAt.toISOString()}>
                      {a.createdAt.toLocaleString("id-ID")}
                    </time>
                  </div>
                  <p className="mt-1 text-sm">{a.content}</p>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
