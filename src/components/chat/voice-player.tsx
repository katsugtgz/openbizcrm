"use client";

import React from "react";
import { formatVoiceDuration } from "./voice-format";

/**
 * Pemutar voice note: elemen <audio> bawaan browser (tanpa dep) +
 * label durasi. preload="none" agar daftar pesan tak mengunduh semua.
 *
 * M16: `stableSrc` mempertahankan URL awal agar regenerasi presigned URL pada
 * polling 5 detik tidak me-reset/menghentikan pemutaran <audio>. Bila URL awal
 * kedaluwarsa (onError) atau pemutar idle dengan URL baru berbeda, URL
 * diperbarui mulus.
 */
export function VoicePlayer({
  src,
  durationSec,
}: {
  src: string;
  durationSec: number;
}) {
  const [stableSrc, setStableSrc] = React.useState(src);
  const audioRef = React.useRef<HTMLAudioElement>(null);

  // Sync a fresh presigned URL when the player is idle (not playing / untouched)
  // so long-open tabs don't hit an expired URL on first play, while active
  // playback is never interrupted or rewound (M16).
  React.useEffect(() => {
    const el = audioRef.current;
    if (
      src &&
      src !== stableSrc &&
      (!el || (el.paused && el.currentTime === 0))
    ) {
      setStableSrc(src);
    }
  }, [src, stableSrc]);

  return (
    <span className="inline-flex max-w-[80%] items-center gap-2 rounded-md bg-accent px-3 py-1.5">
      <span aria-hidden="true">🎙</span>
      <audio
        ref={audioRef}
        controls
        src={stableSrc}
        preload="none"
        onError={() => {
          if (src && src !== stableSrc) {
            setStableSrc(src);
          }
        }}
        aria-label={`Pesan suara ${formatVoiceDuration(durationSec)}`}
        className="h-8 max-w-52"
      />
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatVoiceDuration(durationSec)}
      </span>
    </span>
  );
}
