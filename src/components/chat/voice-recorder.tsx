"use client";

import { Mic, Square, Trash2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatVoiceDuration } from "@/lib/chat/voice-format";
import { useVoiceRecorder } from "./use-voice-recorder";

/** Baris kontrol saat merekam: pil durasi + berhenti + batal. */
function RecordingControls({
  elapsed,
  onStop,
  onCancel,
}: {
  elapsed: number;
  onStop: () => void;
  onCancel: () => void;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <span
        className="inline-flex items-center gap-1.5 rounded-full border border-status-error-border bg-status-error-bg px-2.5 py-1 text-xs font-medium text-status-error-fg tabular-nums"
        role="timer"
        aria-label={`Merekam ${formatVoiceDuration(elapsed)}`}
      >
        <span
          className="size-2 animate-pulse rounded-full bg-status-error-dot"
          aria-hidden="true"
        />
        {formatVoiceDuration(elapsed)}
      </span>
      <Button
        type="button"
        size="icon"
        className="rounded-full"
        onClick={onStop}
        aria-label="Berhenti merekam"
      >
        <Square className="size-4" aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="rounded-full"
        onClick={onCancel}
        aria-label="Batalkan rekaman"
      >
        <Trash2 className="size-4" aria-hidden="true" />
      </Button>
    </span>
  );
}

/**
 * Panel pratinjau: <dialog> non-modal (atribut open, tanpa showModal())
 * supaya composer tetap bisa dipakai. Gaya bawaan <dialog> (margin auto,
 * inset-inline-end, max-width/height) dinetralkan agar kotaknya tetap di
 * bawah tengah layar dengan ukuran yang sama seperti <div> dulu.
 */
function VoicePreviewPanel({
  previewUrl,
  elapsed,
  sending,
  onDiscard,
  onSend,
}: {
  previewUrl: string;
  elapsed: number;
  sending: boolean;
  onDiscard: () => void;
  onSend: () => void;
}) {
  return (
    <dialog
      open
      aria-label="Pratinjau pesan suara"
      className="fixed bottom-4 left-1/2 z-40 m-0 end-auto max-h-none max-w-none w-[min(28rem,calc(100%-2rem))] -translate-x-1/2 rounded-2xl border border-border bg-popover p-3.5 text-popover-foreground shadow-elevation-high"
    >
      <audio
        controls
        src={previewUrl}
        className="h-9 w-full"
        aria-label="Pratinjau rekaman"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">
          {formatVoiceDuration(elapsed)}
        </span>
        <span className="inline-flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onDiscard}
            disabled={sending}
          >
            Rekam ulang
          </Button>
          <Button type="button" size="sm" onClick={onSend} disabled={sending}>
            <Send className="size-4" aria-hidden="true" />
            {sending ? "Mengirim…" : "Kirim"}
          </Button>
        </span>
      </div>
    </dialog>
  );
}

/**
 * Perekam voice note (SPEC #62): idle = tombol mic di baris form;
 * pratinjau = panel bawah (fixed, tak mengganggu layout form).
 * Alur kirim: presign → PUT R2 → sendVoiceNoteAction → onSent (refresh).
 */
export function VoiceRecorder({
  conversationId,
  onSent,
}: {
  conversationId: string;
  onSent: () => void;
}) {
  const recorder = useVoiceRecorder({ conversationId, onSent });

  if (!recorder.supported) {
    return (
      <Button
        type="button"
        variant="outline"
        size="icon"
        disabled
        className="rounded-full"
        title="Peramban tidak mendukung perekaman audio"
        aria-label="Rekam pesan suara (tidak didukung)"
      >
        <Mic className="size-4" aria-hidden="true" />
      </Button>
    );
  }

  if (recorder.state === "recording") {
    return (
      <RecordingControls
        elapsed={recorder.elapsed}
        onStop={recorder.stopRecording}
        onCancel={recorder.cancelRecording}
      />
    );
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="rounded-full"
        onClick={recorder.start}
        disabled={recorder.state === "sending"}
        title="Rekam pesan suara"
        aria-label="Rekam pesan suara"
      >
        <Mic className="size-4" aria-hidden="true" />
      </Button>
      {/* recording sudah early-return di atas; di sini tinggal preview/sending. */}
      {recorder.state !== "idle" && recorder.previewUrl && (
        <VoicePreviewPanel
          previewUrl={recorder.previewUrl}
          elapsed={recorder.elapsed}
          sending={recorder.state === "sending"}
          onDiscard={recorder.discardPreview}
          onSend={recorder.send}
        />
      )}
    </>
  );
}
