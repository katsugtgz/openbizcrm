/**
 * POST /api/ai/chat — HTTP adapter tipis: CSRF -> sesi & peran -> rate limit
 * -> validasi request -> delegasi penuh ke runChatTurn.
 * AI belum dikonfigurasi / gateway non-TLS di produksi => 503 generik.
 */
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import {
  AI_MAX_MESSAGE_LENGTH,
  AiConfigError,
  AiGatewayError,
  AiTurnConflictError,
  AiValidationError,
  runChatTurn,
} from "@/lib/ai/service";
import {
  checkRateLimit,
  isAllowedOrigin,
  isUuid,
  toDomainErrorResponse,
} from "@/app/api/_lib/guards";

/** Throttle endpoint AI mahal: 20 permintaan/menit per user. */
const CHAT_RATE_LIMIT = 20;
const CHAT_RATE_WINDOW_MS = 60_000;

export async function POST(request: Request) {
  // CSRF: tolak Origin/Referer lintas-asal (cookie-authed POST).
  if (!isAllowedOrigin(request)) {
    return Response.json({ error: "Akses ditolak." }, { status: 403 });
  }
  const user = await session.getSession();
  if (!user) {
    return Response.json({ error: "Belum masuk." }, { status: 401 });
  }
  const ids = await resolveSessionIds(user);
  if (!ids) {
    return Response.json({ error: "Akses ditolak." }, { status: 403 });
  }
  const { userId, orgId } = ids;
  try {
    await requireOrgRole(userId, orgId, "member");
  } catch (e) {
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    throw e;
  }

  const throttle = checkRateLimit(
    `ai-chat:${userId}`,
    CHAT_RATE_LIMIT,
    CHAT_RATE_WINDOW_MS,
  );
  if (!throttle.ok) {
    return Response.json(
      { error: "Terlalu banyak permintaan. Coba lagi." },
      {
        status: 429,
        headers: { "Retry-After": String(throttle.retryAfterSec) },
      },
    );
  }

  let message: string;
  let requestedConversationId: string | null;
  try {
    const raw = (await request.json()) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return Response.json({ error: "Body JSON tidak valid." }, { status: 400 });
    }
    const body = raw as {
      message?: unknown;
      conversationId?: unknown;
    };
    message = typeof body.message === "string" ? body.message.trim() : "";
    requestedConversationId =
      typeof body.conversationId === "string" && body.conversationId
        ? body.conversationId
        : null;
  } catch {
    return Response.json({ error: "Body JSON tidak valid." }, { status: 400 });
  }
  if (!message) {
    return Response.json({ error: "Pesan wajib diisi." }, { status: 400 });
  }
  if (message.length > AI_MAX_MESSAGE_LENGTH) {
    return Response.json(
      { error: `Pesan maksimal ${AI_MAX_MESSAGE_LENGTH} karakter.` },
      { status: 413 },
    );
  }
  if (requestedConversationId && !isUuid(requestedConversationId)) {
    return Response.json(
      { error: "Percakapan tidak valid." },
      { status: 400 },
    );
  }

  try {
    const result = await runChatTurn({
      userId,
      orgId,
      message,
      conversationId: requestedConversationId,
    });
    return Response.json({
      conversationId: result.conversationId,
      reply: result.reply,
      summary: result.summary,
    });
  } catch (e) {
    if (e instanceof AiConfigError) {
      if (e.reason === "insecure_url") {
        console.error("AI gateway tidak aman (non-https) di produksi.");
        return Response.json(
          { error: "Layanan AI tidak tersedia." },
          { status: 503 },
        );
      }
      console.error("AI chat belum dikonfigurasi:", e.message);
      return Response.json(
        { error: "Layanan AI belum dikonfigurasi." },
        { status: 503 },
      );
    }
    if (e instanceof AiValidationError) {
      const status = e.code === "MESSAGE_TOO_LONG" ? 413 : 400;
      return Response.json({ error: e.message }, { status });
    }
    if (e instanceof AiTurnConflictError) {
      return Response.json(
        { error: e.message, conversationId: e.conversationId },
        { status: 409 },
      );
    }
    if (e instanceof AiGatewayError) {
      console.error("AI chat provider error:", e.cause ?? e);
      return Response.json(
        { error: e.message, conversationId: e.conversationId },
        { status: 502 },
      );
    }
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    console.error("AI chat error:", e);
    return Response.json(
      { error: "Terjadi kesalahan server." },
      { status: 500 },
    );
  }
}
