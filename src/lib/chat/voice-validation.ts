/**
 * Server-side voice validation helpers (SPEC #62).
 *
 * Kept separate from client-pure `voice-format.ts` so client components do not
 * pull `@/lib/safe-redirect-error` -> `@/lib/org-scope` -> `@/db` into browser bundles.
 */
import { ValidationError } from "@/lib/safe-redirect-error";
import { VOICE_MAX_BYTES, VOICE_MIME_ALLOWLIST } from "./voice-format";

export class VoiceValidationError extends ValidationError {
  constructor(message: string) {
    super(message);
    this.name = "VoiceValidationError";
  }
}

/** Kembalikan MIME dasar yang lolos allowlist, atau tolak. */
export function assertVoiceMime(mimeType: string): string {
  const base = mimeType.split(";")[0].trim().toLowerCase();
  if ((VOICE_MIME_ALLOWLIST as readonly string[]).includes(base)) return base;
  throw new VoiceValidationError("Format audio tidak didukung.");
}

export function assertVoiceSize(sizeBytes: number): void {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new VoiceValidationError("Ukuran audio tidak valid.");
  }
  if (sizeBytes > VOICE_MAX_BYTES) {
    throw new VoiceValidationError("Audio melebihi batas 10 MB.");
  }
}
