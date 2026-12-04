/**
 * POST /api/ai/transcribe — unggah rekaman audio rapat untuk ditranskripsi
 * lewat gateway OpenAI-compatible (`/audio/transcriptions`).
 */
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import { ConfigError, resolveAiConfig } from "@/lib/ai/provider";
import {
  MAX_TRANSCRIBE_BYTES,
  TranscribeValidationError,
  transcribeAudioBuffer,
  validateAudioUpload,
} from "@/lib/ai/transcribe";
import {
  checkRateLimit,
  isAllowedOrigin,
  isInsecureGatewayUrl,
  PayloadTooLargeError,
  readRequestBytesWithLimit,
  toDomainErrorResponse,
} from "@/app/api/_lib/guards";

const TRANSCRIBE_RATE_LIMIT = 10;
const TRANSCRIBE_RATE_WINDOW_MS = 60_000;
// H14: Cap raw multipart body at 10MB audio + 1MB multipart framing overhead.
const MAX_MULTIPART_BODY_BYTES = MAX_TRANSCRIBE_BYTES + 1024 * 1024;

const EXT_TO_AUDIO_MIME: Record<string, string> = {
  ".webm": "audio/webm",
  ".mp3": "audio/mpeg",
  ".mpeg": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
};

function resolveUploadedAudioMime(fileType: string, fileName: string): string {
  const trimmed = fileType.trim();
  if (trimmed) return trimmed;
  // L14: Never default typeless uploads to audio/webm; only infer from an
  // allowlisted audio extension, otherwise return "" so validateAudioUpload -> 400.
  const dot = fileName.lastIndexOf(".");
  if (dot >= 0) {
    const ext = fileName.slice(dot).toLowerCase();
    return EXT_TO_AUDIO_MIME[ext] ?? "";
  }
  return "";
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
    const rawBytes = await readRequestBytesWithLimit(
      request,
      MAX_MULTIPART_BODY_BYTES,
    );
    const contentType = request.headers.get("content-type") ?? "";
    const boundedReq = new Request(request.url, {
      method: "POST",
      headers: contentType ? { "content-type": contentType } : undefined,
      body: Buffer.from(rawBytes),
    });
    formData = await boundedReq.formData();
  } catch (e) {
    if (e instanceof PayloadTooLargeError) {
      return Response.json(
        { error: "Ukuran berkas audio melebihi batas 10 MB." },
        { status: 413 },
      );
    }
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
    const rawFileName =
      "name" in file && typeof file.name === "string" ? file.name.trim() : "";
    // L14: Resolve MIME BEFORE applying any fallback filename so typeless,
    // nameless uploads never silently default to audio/webm -> 400 instead of 502.
    const resolvedMime = resolveUploadedAudioMime(file.type, rawFileName);
    validateAudioUpload(file.size, resolvedMime);
    const fileName = rawFileName || "rekaman.audio";
    const bytes = new Uint8Array(await file.arrayBuffer());
    const transcript = await transcribeAudioBuffer(
      bytes,
      fileName,
      resolvedMime,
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
