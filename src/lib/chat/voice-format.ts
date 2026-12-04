/**
 * Aturan pesan suara chat (SPEC #62) — murni, nol impor server.
 * Dipakai klien (recorder/player/chat-room) + service server agar format selalu sejalan.
 */

/**
 * MIME audio yang diterima — output MediaRecorder lintas browser:
 * Chrome/Edge = audio/webm, Safari = audio/mp4, Firefox = audio/ogg.
 * Suffix codec (";codecs=opus") dipangkas sebelum cek.
 */
export const VOICE_MIME_ALLOWLIST = [
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/x-m4a",
] as const;

/** Batas ukuran satu voice note: 10 MiB (menit audio terkompresi). */
export const VOICE_MAX_BYTES = 10 * 1024 * 1024;

/** Durasi 1 dtk – 10 mnt; perekam berhenti otomatis di batas atas. */
export const VOICE_MIN_DURATION_SEC = 1;
export const VOICE_MAX_DURATION_SEC = 600;

/** Kunci idempotensi kirim pesan/voice: UUID aman-konteks + fallback. */
export function newClientMsgId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

export const newVoiceClientMsgId = newClientMsgId;

/** "M:SS" — deterministik, dipakai isi pesan + label pemutar. */
export function formatVoiceDuration(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

/**
 * Isi pesan teks untuk voice note — deterministik dari durasi sehingga
 * retry idempoten (kunci sama + durasi sama = body sama, lolos cek
 * pemenang ala sendMessage; durasi beda = mismatch, wajib kunci baru).
 */
export function voiceBodyText(durationSec: number): string {
  return `🎙 Pesan suara (${formatVoiceDuration(durationSec)})`;
}

/** Jepit klaim durasi klien ke rentang sah (tak pernah dipercaya bulat). */
export function clampVoiceDuration(durationSec: number): number {
  if (!Number.isFinite(durationSec)) return VOICE_MIN_DURATION_SEC;
  return Math.min(
    VOICE_MAX_DURATION_SEC,
    Math.max(VOICE_MIN_DURATION_SEC, Math.round(durationSec)),
  );
}

/** Ekstensi nama berkas dari MIME (voice note tak punya nama asli). */
export function voiceFileExtension(mimeType: string): string {
  switch (mimeType) {
    case "audio/mp4":
    case "audio/x-m4a":
      return "m4a";
    case "audio/mpeg":
      return "mp3";
    case "audio/ogg":
      return "ogg";
    case "audio/wav":
      return "wav";
    default:
      return "webm";
  }
}
