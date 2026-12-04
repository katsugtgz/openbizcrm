import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { resolveAiConfig } from "@/lib/ai/provider";
import { listMeetingRecaps } from "@/lib/ai/recap";
import {
  computeThisMonthSummary,
  currentMonthStart,
  formatMonthSummary,
} from "@/lib/ai/tools";
import { isInsecureGatewayUrl } from "@/app/api/_lib/guards";
import { PageHeader } from "@/components/page-header";
import { AiAssistantPanel } from "@/components/ai/ai-assistant-panel";

export const metadata = { title: "Asisten AI" };
export const instant = false;

function checkAiGatewayReady(): boolean {
  try {
    const cfg = resolveAiConfig();
    if (
      process.env.NODE_ENV === "production" &&
      isInsecureGatewayUrl(cfg.baseURL)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export default async function AsistenPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  await requireOrgRole(ids.userId, ids.orgId, "member");

  const aiConfigured = checkAiGatewayReady();
  const [recaps, monthSummaryObj] = await Promise.all([
    listMeetingRecaps(ids.userId, ids.orgId),
    computeThisMonthSummary(ids.orgId, currentMonthStart()),
  ]);
  const monthSummary = formatMonthSummary(monthSummaryObj);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Ruang Kerja"
        title="Asisten AI & Rekap Rapat"
        description="Asisten bisnis interaktif dan ringkasan rapat otomatis lengkap dengan ekspor PDF."
      />
      <AiAssistantPanel
        key={ids.orgId}
        aiConfigured={aiConfigured}
        monthSummary={monthSummary}
        initialRecaps={recaps.map((r) => ({
          id: r.id,
          title: r.title,
          summary: r.summary,
          actionItems: r.actionItems,
          audioDurationSec: r.audioDurationSec,
          createdAt: r.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
