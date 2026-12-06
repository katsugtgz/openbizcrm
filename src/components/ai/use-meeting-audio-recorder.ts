"use client";

import React from "react";
import { toast } from "sonner";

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

export function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function useMeetingAudioRecorder(
  onAppendTranscript: (text: string) => void,
) {
  const [recordingAudio, setRecordingAudio] = React.useState(false);
  const [elapsedSec, setElapsedSec] = React.useState(0);
  const [recordedBlob, setRecordedBlob] = React.useState<Blob | null>(null);
  const [recordedPreviewUrl, setRecordedPreviewUrl] = React.useState<
    string | null
  >(null);
  const [dictating, setDictating] = React.useState(false);

  const previewUrlRef = React.useRef<string | null>(null);
  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  const mediaStreamRef = React.useRef<MediaStream | null>(null);
  const chunksRef = React.useRef<Blob[]>([]);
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
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

  React.useEffect(() => {
    return () => {
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      speechRef.current?.stop();
    };
  }, []);

  const clearRecording = React.useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setElapsedSec(0);
    setRecordedBlob(null);
    setRecordedPreviewUrl(null);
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
        const nextUrl = URL.createObjectURL(blob);
        if (previewUrlRef.current) {
          URL.revokeObjectURL(previewUrlRef.current);
        }
        previewUrlRef.current = nextUrl;
        setRecordedBlob(blob);
        setRecordedPreviewUrl(nextUrl);
        stream.getTracks().forEach((t) => t.stop());
      };
      clearRecording();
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
        onAppendTranscript(parts.join(" "));
      }
    };
    recog.onerror = () => setDictating(false);
    recog.onend = () => setDictating(false);
    speechRef.current = recog;
    recog.start();
    setDictating(true);
  }

  return {
    recordingAudio,
    elapsedSec,
    recordedBlob,
    recordedPreviewUrl,
    dictating,
    startAudioRecording,
    stopAudioRecording,
    toggleDictation,
    clearRecording,
  };
}
