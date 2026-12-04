import * as React from "react";
import { toast } from "sonner";
import {
  presignVoiceNoteAction,
  sendVoiceNoteAction,
} from "@/app/(app)/obrolan/actions";
import {
  VOICE_MAX_DURATION_SEC,
  VOICE_MIME_ALLOWLIST,
  clampVoiceDuration,
  newVoiceClientMsgId,
  voiceFileExtension,
} from "@/lib/chat/voice-format";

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

/** Hentikan semua trek mikrofon dan lepas perekam. */
function stopStream(
  streamRef: React.RefObject<MediaStream | null>,
  recorderRef: React.RefObject<MediaRecorder | null>,
): void {
  for (const track of streamRef.current?.getTracks() ?? []) track.stop();
  streamRef.current = null;
  recorderRef.current = null;
}

/** Bersihkan interval timer bila masih berjalan. */
function stopTimer(
  timerRef: React.RefObject<ReturnType<typeof setInterval> | null>,
): void {
  if (timerRef.current) {
    clearInterval(timerRef.current);
    timerRef.current = null;
  }
}

/** stop() on a recorder that has already stopped throws InvalidStateError. */
function stopRecorder(
  recorderRef: React.RefObject<MediaRecorder | null>,
): void {
  const recorder = recorderRef.current;
  if (recorder && recorder.state !== "inactive") recorder.stop();
}

/**
 * Otak perekam voice note (SPEC #62): state idle → recording → preview →
 * sending, timer 250 ms, kepemilikan URL pratinjau, dan alur kirim
 * presign → PUT R2 → sendVoiceNoteAction → onSent.
 */
export function useVoiceRecorder({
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
  // Pemilik URL objek pratinjau: dicabut saat diganti, dibuang, atau lepas.
  const previewUrlRef = React.useRef<string | null>(null);
  // true selama komponen terpasang: izin mikrofon bisa baru dijawab setelah
  // pengguna sudah pindah percakapan.
  const mountedRef = React.useRef(true);
  // true sejak mic ditekan sampai izin dijawab: klik kedua tidak boleh
  // memulai perekaman kedua di samping yang pertama.
  const startingRef = React.useRef(false);
  // Idempotency key + upload fileId owned by the blob currently in preview.
  // Re-sending the same blob reuses both, so the server sees a retry (a no-op
  // if the first attempt was in fact already stored), not a second voice
  // message. fileId is included: same key + different file is rejected by
  // the server.
  const clientMsgIdRef = React.useRef<string | null>(null);
  const uploadedFileIdRef = React.useRef<string | null>(null);

  /** Another blob = another identity: the old key must not carry over. */
  const forgetSendIdentity = () => {
    clientMsgIdRef.current = null;
    uploadedFileIdRef.current = null;
  };

  React.useEffect(() => {
    mountedRef.current = true;
    // Cek di callback rAF (bukan sinkron di body effect): setState
    // langsung di body memicu render bertingkat (react-hooks/set-state).
    const raf = requestAnimationFrame(() => {
      setSupported(
        typeof window !== "undefined" &&
          typeof window.MediaRecorder !== "undefined" &&
          !!navigator.mediaDevices?.getUserMedia,
      );
    });
    // Sekali saat mount: singsingkan semua sumber daya saat lepas.
    return () => {
      mountedRef.current = false;
      cancelAnimationFrame(raf);
      stopTimer(timerRef);
      stopStream(streamRef, recorderRef);
    };
  }, []);

  // Sekali saat mount: cabut URL pratinjau yang masih ditahan ref saat lepas.
  React.useEffect(
    () => () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    },
    [],
  );

  // Ganti URL pratinjau: cabut yang lama, pegang yang baru, terbitkan ke
  // state. create/revoke di luar updater — StrictMode menjalankan updater
  // dua kali, sehingga URL yang dibuat di dalamnya bocor.
  const holdPreviewUrl = (url: string | null) => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = url;
    setPreviewUrl(url);
  };

  async function start() {
    if (startingRef.current) return;
    const mime = pickRecorderMime();
    if (
      typeof window === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      toast.error("Peramban tidak mendukung perekaman audio.");
      return;
    }
    let stream: MediaStream;
    startingRef.current = true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      toast.error("Izin mikrofon ditolak atau tak ada mikrofon.");
      return;
    } finally {
      startingRef.current = false;
    }
    if (!mountedRef.current) {
      // Izin baru dijawab setelah komponen dilepas: jangan merekam tanpa
      // antarmuka — lepas mikrofonnya saja.
      for (const track of stream.getTracks()) track.stop();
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
      stopStream(streamRef, recorderRef);
      toast.error("Perekaman audio gagal dimulai.");
      return;
    }
    mimeRef.current = recorder.mimeType || mime || "audio/webm";
    recorderRef.current = recorder;
    recorder.ondataavailable = (e: BlobEvent) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      stopTimer(timerRef);
      stopStream(streamRef, recorderRef);
      // Komponen sudah lepas (trek mikrofon dihentikan saat unmount, perekam
      // menyusul berhenti): tidak ada pratinjau yang bisa ditampilkan.
      if (!mountedRef.current) {
        chunksRef.current = [];
        return;
      }
      const blob = new Blob(chunksRef.current, { type: mimeRef.current });
      chunksRef.current = [];
      if (blob.size === 0) {
        setState("idle");
        toast.error("Rekaman kosong — coba lagi.");
        return;
      }
      blobRef.current = blob;
      forgetSendIdentity();
      const url = URL.createObjectURL(blob);
      holdPreviewUrl(url);
      setState("preview");
    };
    startRef.current = Date.now();
    setElapsed(0);
    recorder.start(250);
    setState("recording");
    timerRef.current = setInterval(() => {
      const sec = Math.floor((Date.now() - startRef.current) / 1000);
      setElapsed(sec);
      // Auto-stop at the limit (onstop builds the preview). The interval
      // still runs until onstop: the next tick must not call stop() again.
      if (sec >= VOICE_MAX_DURATION_SEC) stopRecorder(recorderRef);
    }, 250);
  }

  function stopRecording() {
    stopRecorder(recorderRef);
  }

  function cancelRecording() {
    // Batal saat merekam: buang tanpa pratinjau.
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.onstop = () => {
        stopTimer(timerRef);
        stopStream(streamRef, recorderRef);
        chunksRef.current = [];
        setState("idle");
      };
      if (recorder.state !== "inactive") recorder.stop();
      else {
        stopTimer(timerRef);
        stopStream(streamRef, recorderRef);
        setState("idle");
      }
    } else {
      stopTimer(timerRef);
      stopStream(streamRef, recorderRef);
      setState("idle");
    }
  }

  function discardPreview() {
    blobRef.current = null;
    forgetSendIdentity();
    holdPreviewUrl(null);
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
      clientMsgIdRef.current ??= newVoiceClientMsgId();
      let fileId = uploadedFileIdRef.current;
      // An upload that already succeeded is not repeated on re-send.
      if (!fileId) {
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
        // Content-Type MUST be the tagged MIME type (cloud-browser pattern).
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
        fileId = uploadedFileIdRef.current = presigned.fileId;
      }
      const sfd = new FormData();
      sfd.set("conversationId", conversationId);
      sfd.set("fileId", fileId);
      sfd.set("durationSec", String(durationSec));
      sfd.set("clientMsgId", clientMsgIdRef.current);
      const sent = await sendVoiceNoteAction(sfd);
      if (!sent.ok) {
        toast.error(sent.error ?? "Gagal mengirim pesan suara.");
        // Server signal: the upload reservation has been cleaned up, fileId
        // is dead. The next Kirim presigns + uploads again with the same key
        // (this attempt never reached the message transaction). Other
        // failures keep the fileId: the previous attempt may already be
        // stored, and a new fileId for that message is rejected by the
        // server.
        if (sent.reupload) uploadedFileIdRef.current = null;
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

  return {
    state,
    supported,
    elapsed,
    previewUrl,
    start,
    stopRecording,
    cancelRecording,
    discardPreview,
    send,
  };
}
