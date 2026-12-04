/**
 * Transkripsi audio & parser berkas transkrip (.txt / .vtt) untuk AI Meeting Recap.
 * Aman diimpor di client maupun server (tanpa import @/db atau modul Node).
 */
import type { AiProviderConfig } from "./provider";

export class TranscribeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export const MAX_TRANSCRIBE_BYTES = 10 * 1024 * 1024; // 10 MB
export const DEFAULT_TRANSCRIBE_MODEL = "whisper-1";
export const AI_TRANSCRIBE_TIMEOUT_MS = 60_000;

const ALLOWED_AUDIO_MIMES = new Set([
  "audio/webm",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/ogg",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "video/webm",
]);

export function normalizeAudioMime(raw: string): string {
  return raw.split(";")[0]?.trim().toLowerCase() ?? "";
}

/** Validasi berkas audio sebelum dikirim ke gateway transkripsi. */
export function validateAudioUpload(size: number, mimeType: string): string {
  if (!Number.isFinite(size) || size <= 0) {
    throw new TranscribeValidationError("Berkas audio kosong.");
  }
  if (size > MAX_TRANSCRIBE_BYTES) {
    throw new TranscribeValidationError("Ukuran berkas audio maksimal 10 MB.");
  }
  const mime = normalizeAudioMime(mimeType);
  if (!ALLOWED_AUDIO_MIMES.has(mime)) {
    throw new TranscribeValidationError(
      "Format audio tidak didukung. Gunakan webm, mp3, wav, ogg, atau m4a.",
    );
  }
  return mime;
}

/**
 * Bersihkan berkas `.txt` atau `.vtt` (WebVTT) menjadi teks transkrip polos.
 */
export function parseTranscriptFileText(
  raw: string,
  fileName?: string,
): string {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  const isVtt =
    fileName?.toLowerCase().endsWith(".vtt") || normalized.startsWith("WEBVTT");
  if (!isVtt) return normalized;

  const lines: string[] = [];
  for (const line of normalized.split("\n")) {
    const t = line.trim();
    if (!t || t === "WEBVTT" || t.startsWith("NOTE ")) continue;
    if (/^\d+$/.test(t)) continue;
    if (/^\d{2}:\d{2}(?::\d{2})?[.,]\d{3}\s+-->\s+\d{2}:\d{2}/.test(t)) {
      continue;
    }
    lines.push(t.replace(/<\/?[^>]+>/g, ""));
  }
  return lines.join("\n").trim();
}

/**
 * Kirim buffer audio ke endpoint OpenAI-compatible `/audio/transcriptions`.
 */
export async function transcribeAudioBuffer(
  audioBytes: Uint8Array,
  fileName: string,
  mimeType: string,
  config: AiProviderConfig,
  opts?: {
    fetchFn?: typeof fetch;
    model?: string;
  },
): Promise<string> {
  const mime = validateAudioUpload(audioBytes.byteLength, mimeType);
  const safeName = fileName.trim() || "rekaman.webm";
  const endpoint = `${config.baseURL.replace(/\/+$/, "")}/audio/transcriptions`;
  const model =
    opts?.model?.trim() ||
    process.env.AI_TRANSCRIBE_MODEL?.trim() ||
    DEFAULT_TRANSCRIBE_MODEL;

  const form = new FormData();
  const copy = new Uint8Array(audioBytes.byteLength);
  copy.set(audioBytes);
  form.append("file", new Blob([copy], { type: mime }), safeName);
  form.append("model", model);
  form.append("language", "id");

  const headers: Record<string, string> = {};
  if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }

  const fetchImpl = opts?.fetchFn ?? fetch;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers,
    body: form,
    signal: AbortSignal.timeout(AI_TRANSCRIBE_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(
      `Gateway transkripsi mengembalikan status ${response.status}.`,
    );
  }
  const data = (await response.json()) as { text?: unknown };
  const text = typeof data.text === "string" ? data.text.trim() : "";
  if (!text) {
    throw new Error("Transkrip kosong dari gateway AI.");
  }
  return text;
}
