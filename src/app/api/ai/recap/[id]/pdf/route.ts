/**
 * GET /api/ai/recap/[id]/pdf — unduh PDF rekap rapat AI org-scoped.
 */
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { buildMeetingRecapPdf } from "@/lib/ai/pdf";
import { getMeetingRecap } from "@/lib/ai/recap";
import {
  checkRateLimit,
  isUuid,
  toDomainErrorResponse,
} from "@/app/api/_lib/guards";

const RECAP_PDF_RATE_LIMIT = 30;
const RECAP_PDF_RATE_WINDOW_MS = 60_000;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const [{ id }, user] = await Promise.all([params, session.getSession()]);
  if (!user) {
    return Response.json({ error: "Belum masuk." }, { status: 401 });
  }
  const ids = await resolveSessionIds(user);
  if (!ids) {
    return Response.json({ error: "Akses ditolak." }, { status: 403 });
  }
  if (!isUuid(id)) {
    return Response.json({ error: "ID rekap tidak valid." }, { status: 400 });
  }

  // L16: Rate-limit PDF generation per user to prevent CPU amplification DoS.
  const throttle = checkRateLimit(
    `ai-recap-pdf:${ids.userId}`,
    RECAP_PDF_RATE_LIMIT,
    RECAP_PDF_RATE_WINDOW_MS,
  );
  if (!throttle.ok) {
    return Response.json(
      { error: "Terlalu banyak permintaan ekspor PDF. Coba lagi." },
      {
        status: 429,
        headers: { "Retry-After": String(throttle.retryAfterSec) },
      },
    );
  }

  try {
    const recap = await getMeetingRecap(ids.userId, ids.orgId, id);
    const pdfBytes = buildMeetingRecapPdf({
      title: recap.title,
      createdAt:
        recap.createdAt instanceof Date
          ? recap.createdAt
          : new Date(recap.createdAt),
      summary: recap.summary,
      actionItems: recap.actionItems,
      transcriptExcerpt: recap.transcript,
    });
    const filename = `rekap-rapat-${id.slice(0, 8)}.pdf`;
    return new Response(Buffer.from(pdfBytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    console.error("AI recap PDF error:", e);
    return Response.json(
      { error: "Terjadi kesalahan server." },
      { status: 500 },
    );
  }
}
