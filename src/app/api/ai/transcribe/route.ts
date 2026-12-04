/**
 * POST /api/ai/transcribe — unggah rekaman audio rapat untuk ditranskripsi
 * lewat gateway OpenAI-compatible (`/audio/transcriptions`).
 */
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { ConfigError, resolveAiConfig } from "@/lib/ai/provider";
import {
  TranscribeValidationError,
  transcribeAudioBuffer,
  validateAudioUpload,
} from "@/lib/ai/transcribe";
import {
  checkRateLimit,
  isAllowedOrigin,
  isInsecureGatewayUrl,
  toDomainErrorResponse,
} from "@/app/api/_lib/guards";

const TRANSCRIBE_RATE_LIMIT = 10;
const TRANSCRIBE_RATE_WINDOW_MS = 60_000;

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
    `ai-transcribe:${ids.userId}`,
    TRANSCRIBE_RATE_LIMIT,
    TRANSCRIBE_RATE_WINDOW_MS,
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

  let config;
  try {
    config = resolveAiConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      return Response.json(
        {
          error:
            "Layanan transkripsi AI belum dikonfigurasi. Set AI_GATEWAY_URL atau gunakan Speech-to-Text browser / unggah transkrip teks.",
        },
        { status: 503 },
      );
    }
    throw e;
  }
  if (
    process.env.NODE_ENV === "production" &&
    isInsecureGatewayUrl(config.baseURL)
  ) {
    return Response.json(
      {
        error:
          "Layanan transkripsi AI belum dikonfigurasi. Set AI_GATEWAY_URL atau gunakan Speech-to-Text browser / unggah transkrip teks.",
      },
      { status: 503 },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json(
      { error: "Form upload audio tidak valid." },
      { status: 400 },
    );
  }

  const file = formData.get("file");
  if (!file || typeof file === "string") {
    return Response.json(
      { error: "Berkas audio wajib diunggah." },
      { status: 400 },
    );
  }

  try {
    validateAudioUpload(file.size, file.type || "audio/webm");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const fileName =
      "name" in file && typeof file.name === "string"
        ? file.name
        : "rekaman.webm";
    const transcript = await transcribeAudioBuffer(
      bytes,
      fileName,
      file.type || "audio/webm",
      config,
    );
    return Response.json({ transcript });
  } catch (e) {
    if (e instanceof TranscribeValidationError) {
      return Response.json({ error: e.message }, { status: 400 });
    }
    console.error("AI transcribe gateway error:", e);
    return Response.json(
      { error: "Gagal mentranskripsi audio via gateway AI." },
      { status: 502 },
    );
  }
}
