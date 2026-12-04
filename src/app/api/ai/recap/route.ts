/**
 * GET & POST /api/ai/recap — daftar rekap rapat org & buat ringkasan rapat AI baru.
 */
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { ConfigError } from "@/lib/ai/provider";
import { generateMeetingRecap, listMeetingRecaps } from "@/lib/ai/recap";
import { ValidationError } from "@/lib/safe-redirect-error";
import {
  checkRateLimit,
  isAllowedOrigin,
  PayloadTooLargeError,
  readJsonWithLimit,
  toDomainErrorResponse,
} from "@/app/api/_lib/guards";

const RECAP_RATE_LIMIT = 10;
const RECAP_RATE_WINDOW_MS = 60_000;
// H15: Bound JSON payload before parsing (50k chars UTF-8 up to 4 bytes/char + framing <= 256 KB).
const MAX_RECAP_BODY_BYTES = 256 * 1024;

export async function GET() {
  const user = await session.getSession();
  if (!user) {
    return Response.json({ error: "Belum masuk." }, { status: 401 });
  }
  const ids = await resolveSessionIds(user);
  if (!ids) {
    return Response.json({ error: "Akses ditolak." }, { status: 403 });
  }
  try {
    const recaps = await listMeetingRecaps(ids.userId, ids.orgId);
    return Response.json(
      { recaps },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (e) {
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    console.error("AI recap list error:", e);
    return Response.json(
      { error: "Terjadi kesalahan server." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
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
  try {
    await requireOrgRole(ids.userId, ids.orgId, "member");
  } catch (e) {
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    throw e;
  }

  const throttle = checkRateLimit(
    `ai-recap:${ids.userId}`,
    RECAP_RATE_LIMIT,
    RECAP_RATE_WINDOW_MS,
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

  let title = "";
  let transcript = "";
  let audioDurationSec: number | undefined;
  try {
    const body = await readJsonWithLimit<{
      title?: unknown;
      transcript?: unknown;
      audioDurationSec?: unknown;
    }>(request, MAX_RECAP_BODY_BYTES);
    title = typeof body?.title === "string" ? body.title : "";
    transcript = typeof body?.transcript === "string" ? body.transcript : "";
    if (typeof body?.audioDurationSec === "number") {
      audioDurationSec = body.audioDurationSec;
    }
  } catch (e) {
    if (e instanceof PayloadTooLargeError) {
      return Response.json(
        { error: "Ukuran payload transkrip melebihi batas maksimum." },
        { status: 413 },
      );
    }
    return Response.json({ error: "Body JSON tidak valid." }, { status: 400 });
  }

  try {
    const recap = await generateMeetingRecap(ids.userId, ids.orgId, {
      title,
      transcript,
      audioDurationSec,
    });
    return Response.json({ recap }, { status: 201 });
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error("AI recap belum dikonfigurasi:", e.message);
      return Response.json(
        {
          error:
            "Layanan AI belum dikonfigurasi. Set AI_GATEWAY_URL untuk mengaktifkan AI Meeting Recap.",
        },
        { status: 503 },
      );
    }
    if (e instanceof ValidationError) {
      return Response.json({ error: e.message }, { status: 400 });
    }
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    console.error("AI recap gateway error:", e);
    return Response.json(
      { error: "Gagal memanggil AI. Coba lagi." },
      { status: 502 },
    );
  }
}
