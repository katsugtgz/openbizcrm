"use client";

import { formatVoiceDuration } from "@/lib/chat/voice-format";

/**
 * Pemutar voice note: elemen <audio> bawaan browser (tanpa dep) +
 * label durasi. preload="none" agar daftar pesan tak mengunduh semua.
 */
export function VoicePlayer({
  src,
  durationSec,
}: {
  src: string;
  durationSec: number;
}) {
  return (
    <span className="inline-flex max-w-[80%] items-center gap-2 rounded-md bg-accent px-3 py-1.5">
      <span aria-hidden="true">🎙</span>
      <audio
        controls
        src={src}
        preload="none"
        aria-label={`Pesan suara ${formatVoiceDuration(durationSec)}`}
        className="h-8 max-w-52"
      />
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatVoiceDuration(durationSec)}
      </span>
    </span>
  );
}
