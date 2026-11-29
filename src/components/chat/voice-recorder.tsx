"use client";

import * as React from "react";
import { Mic, Square, Trash2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  presignVoiceNoteAction,
  sendVoiceNoteAction,
} from "@/app/(app)/obrolan/actions";
import {
  VOICE_MAX_DURATION_SEC,
  VOICE_MIME_ALLOWLIST,
  clampVoiceDuration,
  formatVoiceDuration,
  newVoiceClientMsgId,
  voiceFileExtension,
} from "./voice-format";

type RecorderState = "idle" | "recording" | "preview" | "sending";

function pickRecorderMime(): string {
  if (
    typeof window === "undefined" ||
    typeof window.MediaRecorder === "undefined"
  ) {
    return "";
  }
  for (const mime of VOICE_MIME_ALLOWLIST) {
    try {
      if (window.MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // isTypeSupported melempar untuk string aneh — lanjut kandidat.
    }
  }
  return "";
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
  const [state, setState] = React.useState<RecorderState>("idle");
  // Optimistis true agar SSR = first paint (tanpa mismatch hidrasi);
  // kemampuan riil dicek pasca-paint di effect mount di bawah.
  const [supported, setSupported] = React.useState(true);
  const [elapsed, setElapsed] = React.useState(0);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const recorderRef = React.useRef<MediaRecorder | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const chunksRef = React.useRef<Blob[]>([]);
  const blobRef = React.useRef<Blob | null>(null);
  const mimeRef = React.useRef<string>("");
  const timerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const startRef = React.useRef<number>(0);

  React.useEffect(() => {
    // Cek di callback rAF (bukan sinkron di body effect): setState
    // langsung di body memicu render bertingkat (react-hooks/set-state).
    const raf = requestAnimationFrame(() => {
      setSupported(
        typeof window !== "undefined" &&
          typeof window.MediaRecorder !== "undefined" &&
          !!navigator.mediaDevices?.getUserMedia,
      );
    });
    return () => {
      cancelAnimationFrame(raf);
      if (timerRef.current) clearInterval(timerRef.current);
      stopStream();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
    // Sekali saat mount: singsingkan semua sumber daya saat lepas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function stopStream() {
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    recorderRef.current = null;
  }

  function stopTimer() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  async function start() {
    const mime = pickRecorderMime();
    if (
      typeof window === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      toast.error("Peramban tidak mendukung perekaman audio.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      toast.error("Izin mikrofon ditolak atau tak ada mikrofon.");
      return;
    }
    streamRef.current = stream;
    chunksRef.current = [];
    let recorder: MediaRecorder;
    try {
      recorder = mime
        ? new MediaRecorder(stream, { mimeType: mime })
        : new MediaRecorder(stream);
    } catch {
      stopStream();
      toast.error("Perekaman audio gagal dimulai.");
      return;
    }
    mimeRef.current = recorder.mimeType || mime || "audio/webm";
    recorderRef.current = recorder;
    recorder.ondataavailable = (e: BlobEvent) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      stopTimer();
      stopStream();
      const blob = new Blob(chunksRef.current, { type: mimeRef.current });
      chunksRef.current = [];
      if (blob.size === 0) {
        setState("idle");
        toast.error("Rekaman kosong — coba lagi.");
        return;
      }
      blobRef.current = blob;
      setPreviewUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return URL.createObjectURL(blob);
      });
      setState("preview");
    };
    startRef.current = Date.now();
    setElapsed(0);
    recorder.start(250);
    setState("recording");
    timerRef.current = setInterval(() => {
      const sec = Math.floor((Date.now() - startRef.current) / 1000);
      setElapsed(sec);
      // Berhenti otomatis di batas (onstop membangun pratinjau).
      if (sec >= VOICE_MAX_DURATION_SEC) recorderRef.current?.stop();
    }, 250);
  }

  function cancelRecording() {
    // Batal saat merekam: buang tanpa pratinjau.
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.onstop = () => {
        stopTimer();
        stopStream();
        chunksRef.current = [];
        setState("idle");
      };
      if (recorder.state !== "inactive") recorder.stop();
      else {
        stopTimer();
        stopStream();
        setState("idle");
      }
    } else {
      stopTimer();
      stopStream();
      setState("idle");
    }
  }

  function discardPreview() {
    blobRef.current = null;
    setPreviewUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return null;
    });
    setElapsed(0);
    setState("idle");
  }

  async function send() {
    const blob = blobRef.current;
    if (!blob || state === "sending") return;
    const durationSec = clampVoiceDuration(
      elapsed > 0 ? elapsed : Math.ceil(blob.size / 16000),
    );
    setState("sending");
    try {
      const ext = voiceFileExtension(
        mimeRef.current.split(";")[0].trim().toLowerCase(),
      );
      const fileName = `voice-note-${Date.now()}.${ext}`;
      const pfd = new FormData();
      pfd.set("fileName", fileName);
      pfd.set("mimeType", blob.type || mimeRef.current);
      pfd.set("sizeBytes", String(blob.size));
      const presigned = await presignVoiceNoteAction(pfd);
      if (
        !presigned.ok ||
        !presigned.uploadUrl ||
        !presigned.fileId ||
        !presigned.contentType
      ) {
        toast.error(presigned.error ?? "Gagal menyiapkan unggahan audio.");
        setState("preview");
        return;
      }
      // Content-Type WAJIB MIME bertanda (pola cloud-browser).
      const put = await fetch(presigned.uploadUrl, {
        method: "PUT",
        body: blob,
        headers: { "Content-Type": presigned.contentType },
      });
      if (!put.ok) {
        toast.error(`Unggahan audio gagal (HTTP ${put.status}).`);
        setState("preview");
        return;
      }
      const sfd = new FormData();
      sfd.set("conversationId", conversationId);
      sfd.set("fileId", presigned.fileId);
      sfd.set("durationSec", String(durationSec));
      // Kunci baru tiap ketuk Kirim (tombol disabled saat sending —
      // double-tap tak mungkin; retry manual tak pernah mismatch).
      sfd.set("clientMsgId", newVoiceClientMsgId());
      const sent = await sendVoiceNoteAction(sfd);
      if (!sent.ok) {
        toast.error(sent.error ?? "Gagal mengirim pesan suara.");
        setState("preview");
        return;
      }
      discardPreview();
      onSent();
    } catch {
      toast.error("Gagal mengirim pesan suara.");
      setState("preview");
    }
  }

  if (!supported) {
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

  if (state === "recording") {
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
          onClick={() => recorderRef.current?.stop()}
          aria-label="Berhenti merekam"
        >
          <Square className="size-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="rounded-full"
          onClick={cancelRecording}
          aria-label="Batalkan rekaman"
        >
          <Trash2 className="size-4" aria-hidden="true" />
        </Button>
      </span>
    );
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="rounded-full"
        onClick={start}
        disabled={state === "sending"}
        title="Rekam pesan suara"
        aria-label="Rekam pesan suara"
      >
        <Mic className="size-4" aria-hidden="true" />
      </Button>
      {/* recording sudah early-return di atas; di sini tinggal preview/sending. */}
      {state !== "idle" && previewUrl && (
        <div
          role="dialog"
          aria-label="Pratinjau pesan suara"
          className="fixed bottom-4 left-1/2 z-40 w-[min(28rem,calc(100%-2rem))] -translate-x-1/2 rounded-2xl border border-border bg-popover p-3.5 text-popover-foreground shadow-elevation-high"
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
                onClick={discardPreview}
                disabled={state === "sending"}
              >
                Rekam ulang
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={send}
                disabled={state === "sending"}
              >
                <Send className="size-4" aria-hidden="true" />
                {state === "sending" ? "Mengirim…" : "Kirim"}
              </Button>
            </span>
          </div>
        </div>
      )}
    </>
  );
}
