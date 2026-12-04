"use client";

import React from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  FileAudio,
  FileText,
  Loader2,
  Mic,
  SendHorizontal,
  Sparkles,
  Square,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { parseTranscriptFileText } from "@/lib/ai/transcribe";
import { Badge } from "@/components/ui/badge";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";

export interface SerializedMeetingRecap {
  id: string;
  title: string;
  summary: string;
  actionItems: string[];
  audioDurationSec: number | null;
  createdAt: string;
}

interface ChatEntry {
  id: string;
  role: "user" | "assistant";
  content: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function AiAssistantPanel({
  aiConfigured,
  monthSummary,
  initialRecaps,
}: {
  aiConfigured: boolean;
  monthSummary: string;
  initialRecaps: SerializedMeetingRecap[];
}) {
  // ---------------- Tab 1: Asisten Bisnis ----------------
  const [conversationId, setConversationId] = React.useState<string | null>(
    null,
  );
  const [chatMessages, setChatMessages] = React.useState<ChatEntry[]>([]);
  const [chatInput, setChatInput] = React.useState("");
  const [chatSending, setChatSending] = React.useState(false);

  async function sendChat(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const message = chatInput.trim();
    if (!message || chatSending) return;
    setChatSending(true);
    const localId = `u-${Date.now()}`;
    setChatMessages((prev) => [
      ...prev,
      { id: localId, role: "user", content: message },
    ]);
    setChatInput("");
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          ...(conversationId ? { conversationId } : {}),
        }),
      });
      const json = (await res.json()) as {
        conversationId?: string;
        reply?: string;
        error?: string;
      };
      // M23: Persist server-returned conversationId BEFORE error checks so
      // 409/502 retries reuse the same conversation instead of orphaning it.
      if (json.conversationId) setConversationId(json.conversationId);
      if (!res.ok) {
        setChatMessages((prev) => prev.filter((m) => m.id !== localId));
        setChatInput((cur) => (cur ? cur : message));
        toast.error(json.error ?? "Gagal memanggil Asisten AI.");
        return;
      }
      if (json.reply) {
        setChatMessages((prev) => [
          ...prev,
          { id: `a-${Date.now()}`, role: "assistant", content: json.reply! },
        ]);
      }
    } catch {
      setChatMessages((prev) => prev.filter((m) => m.id !== localId));
      setChatInput((cur) => (cur ? cur : message));
      toast.error("Gagal menghubungi server AI.");
    } finally {
      setChatSending(false);
    }
  }

  // ---------------- Tab 2: Rekap Rapat AI ----------------
  const [recaps, setRecaps] =
    React.useState<SerializedMeetingRecap[]>(initialRecaps);
  const [title, setTitle] = React.useState("");
  const [transcript, setTranscript] = React.useState("");
  const [recapLoading, setRecapLoading] = React.useState(false);
  const [transcribing, setTranscribing] = React.useState(false);

  // Browser MediaRecorder state
  const [recordingAudio, setRecordingAudio] = React.useState(false);
  const [elapsedSec, setElapsedSec] = React.useState(0);
  const [recordedBlob, setRecordedBlob] = React.useState<Blob | null>(null);
  const [recordedPreviewUrl, setRecordedPreviewUrl] = React.useState<
    string | null
  >(null);
  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  const mediaStreamRef = React.useRef<MediaStream | null>(null);
  const chunksRef = React.useRef<Blob[]>([]);

  // Live Web Speech API dictation state
  const [dictating, setDictating] = React.useState(false);
  const speechRef = React.useRef<SpeechRecognitionLike | null>(null);

  React.useEffect(() => {
    if (!recordingAudio) return;
    const id = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [recordingAudio]);

  // M24: Keep blob URL revocation separate from media/speech unmount cleanup
  // so stopping an audio recording never kills active Web Speech dictation.
  React.useEffect(() => {
    return () => {
      if (recordedPreviewUrl) URL.revokeObjectURL(recordedPreviewUrl);
    };
  }, [recordedPreviewUrl]);

  React.useEffect(() => {
    return () => {
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      speechRef.current?.stop();
    };
  }, []);

  async function startAudioRecording() {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      toast.error("Peramban tidak mendukung perekaman audio.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        setRecordedBlob(blob);
        setRecordedPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return URL.createObjectURL(blob);
        });
        stream.getTracks().forEach((t) => t.stop());
      };
      setElapsedSec(0);
      setRecordedBlob(null);
      recorder.start();
      setRecordingAudio(true);
    } catch {
      toast.error("Izin mikrofon ditolak atau perangkat audio tidak tersedia.");
    }
  }

  function stopAudioRecording() {
    mediaRecorderRef.current?.stop();
    setRecordingAudio(false);
  }

  function toggleDictation() {
    if (dictating) {
      speechRef.current?.stop();
      setDictating(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!Ctor) {
      toast.error(
        "Speech-to-Text peramban tidak tersedia. Gunakan unggah audio atau tempel transkrip.",
      );
      return;
    }
    const recog = new Ctor();
    recog.lang = "id-ID";
    recog.continuous = true;
    recog.interimResults = false;
    recog.onresult = (ev) => {
      const parts: string[] = [];
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const item = ev.results[i];
        if (item?.isFinal && item[0]?.transcript) {
          parts.push(item[0].transcript.trim());
        }
      }
      if (parts.length > 0) {
        setTranscript((prev) =>
          [prev.trim(), parts.join(" ")].filter(Boolean).join("\n"),
        );
      }
    };
    recog.onerror = () => setDictating(false);
    recog.onend = () => setDictating(false);
    speechRef.current = recog;
    recog.start();
    setDictating(true);
  }

  async function transcribeFile(file: Blob, fileName: string) {
    setTranscribing(true);
    try {
      const fd = new FormData();
      fd.set("file", file, fileName);
      const res = await fetch("/api/ai/transcribe", {
        method: "POST",
        body: fd,
      });
      const json = (await res.json()) as {
        transcript?: string;
        error?: string;
      };
      if (!res.ok) {
        toast.error(json.error ?? "Transkripsi audio gagal.");
        return;
      }
      if (json.transcript) {
        setTranscript((prev) =>
          [prev.trim(), json.transcript!.trim()].filter(Boolean).join("\n"),
        );
        toast.success("Audio berhasil ditranskripsi.");
      }
    } catch {
      toast.error("Gagal mengirim berkas audio.");
    } finally {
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
    setTranscript((prev) => [prev.trim(), cleaned].filter(Boolean).join("\n"));
    toast.success(`Transkrip "${file.name}" dimuat.`);
  }

  async function handleAudioUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await transcribeFile(file, file.name);
  }

  async function submitRecap(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!title.trim() || !transcript.trim() || recapLoading) return;
    setRecapLoading(true);
    try {
      const res = await fetch("/api/ai/recap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          transcript: transcript.trim(),
          ...(elapsedSec > 0 ? { audioDurationSec: elapsedSec } : {}),
        }),
      });
      const json = (await res.json()) as {
        recap?: SerializedMeetingRecap;
        error?: string;
      };
      if (!res.ok) {
        toast.error(json.error ?? "Gagal membuat ringkasan rapat.");
        return;
      }
      if (json.recap) {
        setRecaps((prev) => [json.recap!, ...prev]);
        setTitle("");
        setTranscript("");
        setElapsedSec(0);
        setRecordedBlob(null);
        // M24: Clear preview URL on recap submit so its object URL is revoked.
        setRecordedPreviewUrl(null);
        toast.success("Ringkasan rapat berhasil dibuat.");
      }
    } catch {
      toast.error("Gagal menghubungi layanan AI Meeting Recap.");
    } finally {
      setRecapLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      {!aiConfigured && (
        <div className="flex items-start gap-2.5 rounded-xl border border-status-warning-border/75 bg-status-warning-bg px-4 py-3 text-sm text-status-warning-fg">
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          <div className="space-y-0.5">
            <p className="font-medium">
              Gateway AI (AI_GATEWAY_URL) belum dikonfigurasi
            </p>
            <p className="text-xs leading-relaxed opacity-90">
              Set <code>AI_GATEWAY_URL</code> (endpoint OpenAI-compatible HTTPS)
              dan opsional <code>AI_GATEWAY_API_KEY</code> untuk mengaktifkan
              Asisten Bisnis dan Rekap Rapat AI otomatis. Dikte browser serta
              impor berkas <code>.txt</code>/<code>.vtt</code> tetap tersedia.
            </p>
          </div>
        </div>
      )}

      <Tabs defaultValue="chat" className="space-y-4">
        <TabsList>
          <TabsTrigger value="chat" className="gap-1.5">
            <Bot className="size-3.5" aria-hidden="true" />
            <span>Asisten Bisnis</span>
          </TabsTrigger>
          <TabsTrigger value="recap" className="gap-1.5">
            <Sparkles className="size-3.5" aria-hidden="true" />
            <span>Rekap Rapat AI</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="chat" className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
            <Card className="flex min-h-[420px] flex-col">
              <CardHeader className="border-b border-border pb-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">
                      Asisten Bisnis OpenBizCRM
                    </CardTitle>
                    <CardDescription>
                      Tanyakan performa penjualan, faktur, atau ringkasan
                      operasional bulan ini.
                    </CardDescription>
                  </div>
                  <Badge variant={aiConfigured ? "success" : "warning"} dot>
                    {aiConfigured ? "Gateway Siap" : "Belum Dikonfigurasi"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col justify-between gap-4 pt-4">
                <div className="flex-1 space-y-3 overflow-y-auto pr-1">
                  {chatMessages.length === 0 ? (
                    <div className="flex h-48 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
                      <Bot className="size-7 opacity-40" aria-hidden="true" />
                      <p>
                        Mulai percakapan dengan menulis pertanyaan bisnis Anda
                        di bawah.
                      </p>
                    </div>
                  ) : (
                    chatMessages.map((m) => (
                      <div
                        key={m.id}
                        className={`flex ${
                          m.role === "user" ? "justify-end" : "justify-start"
                        }`}
                      >
                        <div
                          className={`max-w-[82%] whitespace-pre-wrap rounded-2xl border px-4 py-2.5 text-sm leading-relaxed ${
                            m.role === "user"
                              ? "border-chat-outgoing-border bg-chat-outgoing-bg text-chat-outgoing-fg"
                              : "border-border bg-muted/40 text-foreground"
                          }`}
                        >
                          {m.content}
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={sendChat} className="flex items-center gap-2">
                  <Input
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Contoh: Bagaimana ringkasan penjualan POS & faktur bulan ini?"
                    aria-label="Pertanyaan untuk Asisten AI"
                    disabled={chatSending}
                  />
                  <Button
                    type="submit"
                    disabled={chatSending || !chatInput.trim()}
                  >
                    {chatSending ? (
                      <Loader2
                        className="size-4 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <SendHorizontal className="size-4" aria-hidden="true" />
                    )}
                    <span>Kirim</span>
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="h-fit">
              <CardHeader>
                <CardTitle className="text-sm">Konteks Bulan Ini</CardTitle>
                <CardDescription>
                  Ringkasan data org yang disertakan pada prompt Asisten AI.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <pre className="whitespace-pre-wrap rounded-xl border border-border bg-muted/35 p-3 font-sans text-xs leading-relaxed text-muted-foreground">
                  {monthSummary}
                </pre>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="recap" className="space-y-5">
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
              <form onSubmit={submitRecap} className="space-y-4">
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

                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/30 p-3">
                  {!recordingAudio ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void startAudioRecording()}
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
                      onClick={stopAudioRecording}
                    >
                      <Square className="size-3.5" aria-hidden="true" />
                      <span>Berhenti ({formatDuration(elapsedSec)})</span>
                    </Button>
                  )}

                  <Button
                    type="button"
                    variant={dictating ? "secondary" : "outline"}
                    size="sm"
                    onClick={toggleDictation}
                  >
                    <Mic className="size-3.5" aria-hidden="true" />
                    <span>
                      {dictating ? "Hentikan Dikte" : "Dikte Langsung (ID)"}
                    </span>
                  </Button>

                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent">
                    <FileAudio className="size-3.5" aria-hidden="true" />
                    <span>Unggah Audio</span>
                    <input
                      type="file"
                      accept="audio/*,video/webm,.webm,.mp3,.wav,.m4a,.ogg"
                      className="sr-only"
                      onChange={(e) => void handleAudioUpload(e)}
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
                      onChange={(e) => void handleTranscriptUpload(e)}
                    />
                  </label>

                  {transcribing && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Loader2
                        className="size-3.5 animate-spin"
                        aria-hidden="true"
                      />
                      Mentranskripsi audio…
                    </span>
                  )}
                </div>

                {recordedBlob && recordedPreviewUrl && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3">
                    <audio
                      controls
                      src={recordedPreviewUrl}
                      className="h-9 max-w-full flex-1"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={transcribing}
                      onClick={() => {
                        // L15: Match filename extension to recorded MIME so Safari/iOS
                        // audio/mp4 blobs are not mislabeled as .webm.
                        const mime = (recordedBlob.type || "").toLowerCase();
                        const ext =
                          mime.includes("mp4") || mime.includes("m4a")
                            ? "m4a"
                            : mime.includes("ogg")
                              ? "ogg"
                              : mime.includes("mpeg") || mime.includes("mp3")
                                ? "mp3"
                                : mime.includes("wav")
                                  ? "wav"
                                  : "webm";
                        void transcribeFile(
                          recordedBlob,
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
                    disabled={
                      recapLoading || !title.trim() || !transcript.trim()
                    }
                  >
                    {recapLoading ? (
                      <Loader2
                        className="size-4 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Sparkles className="size-4" aria-hidden="true" />
                    )}
                    <span>
                      {recapLoading ? "Meringkas…" : "Buat Ringkasan AI"}
                    </span>
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <div className="space-y-3">
            <h2 className="font-heading text-sm font-semibold text-foreground">
              Riwayat Rekap Rapat ({recaps.length})
            </h2>
            {recaps.length === 0 ? (
              <Card>
                <CardContent className="py-8 text-center text-sm text-muted-foreground">
                  Belum ada rekap rapat yang disimpan.
                </CardContent>
              </Card>
            ) : (
              recaps.map((recap) => (
                <Card key={recap.id}>
                  <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1">
                      <CardTitle className="text-base">{recap.title}</CardTitle>
                      <CardDescription>
                        {new Date(recap.createdAt).toLocaleString("id-ID", {
                          timeZone: "Asia/Jakarta",
                        })}{" "}
                        WIB
                        {recap.audioDurationSec !== null
                          ? ` · Durasi ${formatDuration(recap.audioDurationSec)}`
                          : ""}
                      </CardDescription>
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <a href={`/api/ai/recap/${recap.id}/pdf`} download>
                        <Download className="size-3.5" aria-hidden="true" />
                        <span>Unduh PDF</span>
                      </a>
                    </Button>
                  </CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    <div className="whitespace-pre-wrap leading-relaxed text-foreground">
                      {recap.summary}
                    </div>
                    {recap.actionItems.length > 0 && (
                      <div className="rounded-xl border border-border bg-muted/30 p-3">
                        <p className="mb-1.5 text-xs font-semibold text-muted-foreground uppercase">
                          Tindak Lanjut
                        </p>
                        <ul className="space-y-1">
                          {recap.actionItems.map((item, idx) => (
                            <li
                              key={`${recap.id}-ai-${idx}`}
                              className="flex items-start gap-2 text-xs text-foreground"
                            >
                              <CheckCircle2
                                className="mt-0.5 size-3.5 shrink-0 text-status-success-fg"
                                aria-hidden="true"
                              />
                              <span>{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
