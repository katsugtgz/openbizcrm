import { isUuid } from "@/lib/org-scope";
import { exportBankTransfer } from "@/lib/payroll/service";
import { checkRateLimit } from "@/lib/rate-limit";
import { resolveApiWorkspaceSession } from "@/lib/workspace-session";
import { toDomainErrorResponse } from "@/app/api/_lib/guards";

/** Throttle ekspor CSV sensitif: 30 permintaan/menit per user. */
const EXPORT_RATE_LIMIT = 30;
const EXPORT_RATE_WINDOW_MS = 60_000;

/** CSV transfer bank untuk satu payroll run (CSV text/plain download). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const [{ runId }, auth] = await Promise.all([
    params,
    resolveApiWorkspaceSession("admin"),
  ]);
  if (auth instanceof Response) return auth;
  const { userId, orgId } = auth;

  // UUID dicek dulu: nilai liar jadi 400 (dan filename aman hex), bukan
  // 500 dari cast uuid PG.
  if (!isUuid(runId)) {
    return new Response("ID run tidak valid.", { status: 400 });
  }

  const throttle = checkRateLimit(
    `payroll-export:${userId}`,
    EXPORT_RATE_LIMIT,
    EXPORT_RATE_WINDOW_MS,
  );
  if (!throttle.ok) {
    return new Response("Terlalu banyak permintaan. Coba lagi.", {
      status: 429,
      headers: { "Retry-After": String(throttle.retryAfterSec) },
    });
  }

  try {
    const csv = await exportBankTransfer(userId, orgId, runId);
    const filename = `transfer-bank-${runId.slice(0, 8)}.csv`;
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store, private",
        Pragma: "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    console.error("Payroll export error:", e);
    return new Response("Terjadi kesalahan server.", { status: 500 });
  }
}
