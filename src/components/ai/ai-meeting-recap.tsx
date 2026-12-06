"use client";

import React from "react";
import {
  FileAudio,
  FileText,
  Loader2,
  Mic,
  Sparkles,
  Square,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { parseTranscriptFileText } from "@/lib/ai/transcribe";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  RecapHistoryList,
  type SerializedMeetingRecap,
} from "./ai-recap-history";
import {
  formatDuration,
  useMeetingAudioRecorder,
} from "./use-meeting-audio-recorder";

// L15: Match filename extension to recorded MIME so Safari/iOS
// audio/mp4 blobs are not mislabeled as .webm.
function recordedAudioExtension(mimeType: string): string {
  const mime = mimeType.toLowerCase();
  if (mime.includes("mp4") || mime.includes("m4a")) return "m4a";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("wav")) return "wav";
  return "webm";
}

function RecorderToolbar({
  recordingAudio,
  elapsedSec,
  dictating,
  transcribing,
  onStartRecording,
  onStopRecording,
  onToggleDictation,
  onAudioFile,
  onTranscriptFile,
}: {
  recordingAudio: boolean;
  elapsedSec: number;
  dictating: boolean;
  transcribing: boolean;
  onStartRecording: () => void;
  onStopRecording: () => void;
  onToggleDictation: () => void;
  onAudioFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onTranscriptFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/30 p-3">
      {!recordingAudio ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onStartRecording}
          disabled={transcribing}
        >
          <Mic className="size-3.5" aria-hidden="true" />
          <span>Rekam Audio Rapat</span>
        </Button>
      ) : (
        <Button
          type="button"
          variant="destructive"
          size="sm"
          onClick={onStopRecording}
        >
          <Square className="size-3.5" aria-hidden="true" />
          <span>Berhenti ({formatDuration(elapsedSec)})</span>
        </Button>
      )}

      <Button
        type="button"
        variant={dictating ? "secondary" : "outline"}
        size="sm"
        onClick={onToggleDictation}
      >
        <Mic className="size-3.5" aria-hidden="true" />
        <span>{dictating ? "Hentikan Dikte" : "Dikte Langsung (ID)"}</span>
      </Button>

      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent">
        <FileAudio className="size-3.5" aria-hidden="true" />
        <span>Unggah Audio</span>
        <input
          type="file"
          accept="audio/*,video/webm,.webm,.mp3,.wav,.m4a,.ogg"
          className="sr-only"
          onChange={onAudioFile}
          disabled={transcribing}
        />
      </label>

      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent">
        <Upload className="size-3.5" aria-hidden="true" />
        <span>Impor .txt / .vtt</span>
        <input
          type="file"
          accept=".txt,.vtt,text/plain,text/vtt"
          className="sr-only"
          onChange={onTranscriptFile}
        />
      </label>

      {transcribing && (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          Mentranskripsi audio…
        </span>
      )}
    </div>
  );
}

export function AiMeetingRecap({
  initialRecaps,
}: {
  initialRecaps: SerializedMeetingRecap[];
}) {
  const [recaps, setRecaps] =
    React.useState<SerializedMeetingRecap[]>(initialRecaps);
  const [title, setTitle] = React.useState("");
  const [transcript, setTranscript] = React.useState("");
  const [recapLoading, setRecapLoading] = React.useState(false);
  const [transcribing, setTranscribing] = React.useState(false);
  const transcribingRef = React.useRef(false);
  const recapBusyRef = React.useRef(false);

  const appendTranscript = React.useCallback((addition: string) => {
    setTranscript((prev) =>
      [prev.trim(), addition.trim()].filter(Boolean).join("\n"),
    );
  }, []);

  const recorder = useMeetingAudioRecorder(appendTranscript);

  async function transcribeFile(file: Blob, fileName: string) {
    if (transcribingRef.current) return;
    transcribingRef.current = true;
    setTranscribing(true);
    try {
      const fd = new FormData();
      fd.set("file", file, fileName);
      const res = await fetch("/api/ai/transcribe", {
        method: "POST",
        body: fd,
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        toast.error(errJson.error ?? "Transkripsi audio gagal.");
        return;
      }
      const json = (await res.json()) as { transcript?: string };
      if (json.transcript) {
        appendTranscript(json.transcript);
        toast.success("Audio berhasil ditranskripsi.");
      }
    } catch {
      toast.error("Gagal mengirim berkas audio.");
    } finally {
      transcribingRef.current = false;
      setTranscribing(false);
    }
  }

  async function handleTranscriptUpload(
    e: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const raw = await file.text();
    const cleaned = parseTranscriptFileText(raw, file.name);
    if (!cleaned) {
      toast.error("Berkas transkrip kosong.");
      return;
    }
    appendTranscript(cleaned);
    toast.success(`Transkrip "${file.name}" dimuat.`);
  }

  async function handleAudioUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await transcribeFile(file, file.name);
  }

  async function submitRecap() {
    if (
      !title.trim() ||
      !transcript.trim() ||
      recapBusyRef.current ||
      recapLoading
    ) {
      return;
    }
    recapBusyRef.current = true;
    setRecapLoading(true);
    try {
      const res = await fetch("/api/ai/recap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          transcript: transcript.trim(),
          ...(recorder.elapsedSec > 0
            ? { audioDurationSec: recorder.elapsedSec }
            : {}),
        }),
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        toast.error(errJson.error ?? "Gagal membuat ringkasan rapat.");
        return;
      }
      const json = (await res.json()) as { recap?: SerializedMeetingRecap };
      if (json.recap) {
        setRecaps((prev) => [json.recap!, ...prev]);
        setTitle("");
        setTranscript("");
        recorder.clearRecording();
        toast.success("Ringkasan rapat berhasil dibuat.");
      }
    } catch {
      toast.error("Gagal menghubungi layanan AI Meeting Recap.");
    } finally {
      recapBusyRef.current = false;
      setRecapLoading(false);
    }
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Buat Rekap Rapat (Rekam / Transkrip → Ringkasan → PDF)
          </CardTitle>
          <CardDescription>
            Rekam rapat langsung dari peramban, unggah audio, impor file{" "}
            <code>.txt</code>/<code>.vtt</code>, atau tempel transkrip untuk
            diringkas AI dan diunduh sebagai PDF.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={() => void submitRecap()} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="recap-title">Judul Rapat</Label>
              <Input
                id="recap-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Contoh: Rapat Evaluasi Penjualan Mingguan"
                maxLength={200}
                required
              />
            </div>

            <RecorderToolbar
              recordingAudio={recorder.recordingAudio}
              elapsedSec={recorder.elapsedSec}
              dictating={recorder.dictating}
              transcribing={transcribing}
              onStartRecording={() => void recorder.startAudioRecording()}
              onStopRecording={recorder.stopAudioRecording}
              onToggleDictation={recorder.toggleDictation}
              onAudioFile={(e) => void handleAudioUpload(e)}
              onTranscriptFile={(e) => void handleTranscriptUpload(e)}
            />

            {recorder.recordedBlob && recorder.recordedPreviewUrl && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3">
                <audio
                  controls
                  src={recorder.recordedPreviewUrl}
                  className="h-9 max-w-full flex-1"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={transcribing}
                  onClick={() => {
                    if (!recorder.recordedBlob) return;
                    const ext = recordedAudioExtension(
                      recorder.recordedBlob.type || "",
                    );
                    void transcribeFile(
                      recorder.recordedBlob,
                      `rekaman-rapat.${ext}`,
                    );
                  }}
                >
                  {transcribing ? (
                    <Loader2
                      className="size-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <FileText className="size-3.5" aria-hidden="true" />
                  )}
                  <span>Transkrip Audio via AI</span>
                </Button>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="recap-transcript">Transkrip Rapat</Label>
              <Textarea
                id="recap-transcript"
                value={transcript}
                onChange={(e) => setTranscript(e.target.value)}
                placeholder="Hasil dikte, transkripsi audio, atau catatan rapat Anda akan muncul di sini…"
                rows={7}
                maxLength={50_000}
                required
              />
            </div>

            <div className="flex justify-end">
              <Button
                type="submit"
                disabled={recapLoading || !title.trim() || !transcript.trim()}
              >
                {recapLoading ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="size-4" aria-hidden="true" />
                )}
                <span>{recapLoading ? "Meringkas…" : "Buat Ringkasan AI"}</span>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <RecapHistoryList recaps={recaps} />
    </div>
  );
}
