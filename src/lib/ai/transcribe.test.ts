import { describe, expect, it, vi } from "vitest";
import {
  MAX_TRANSCRIBE_BYTES,
  parseTranscriptFileText,
  transcribeAudioBuffer,
  validateAudioUpload,
} from "./transcribe";

describe("ai transcribe helpers (pure + fetch adapter)", () => {
  it("validates audio MIME and size limits", () => {
    expect(validateAudioUpload(1024, "audio/webm;codecs=opus")).toBe(
      "audio/webm",
    );
    expect(() => validateAudioUpload(0, "audio/webm")).toThrow("kosong");
    expect(() =>
      validateAudioUpload(MAX_TRANSCRIBE_BYTES + 1, "audio/mp3"),
    ).toThrow("10 MB");
    expect(() => validateAudioUpload(500, "application/pdf")).toThrow(
      "Format audio",
    );
  });

  it("parses .txt and .vtt transcript files cleanly", () => {
    expect(parseTranscriptFileText("Halo tim.\nAgenda Q4.", "rapat.txt")).toBe(
      "Halo tim.\nAgenda Q4.",
    );

    const vtt = [
      "WEBVTT",
      "",
      "1",
      "00:00:01.000 --> 00:00:03.500",
      "<v Budi>Selamat pagi semua.</v>",
      "",
      "2",
      "00:00:04.000 --> 00:00:06.000",
      "Mari mulai evaluasi.",
    ].join("\n");
    expect(parseTranscriptFileText(vtt, "rapat.vtt")).toBe(
      "Selamat pagi semua.\nMari mulai evaluasi.",
    );
  });

  it("posts multipart audio to /audio/transcriptions with bearer key", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ text: "  Hasil transkripsi rapat. " }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    const text = await transcribeAudioBuffer(
      new Uint8Array([1, 2, 3, 4]),
      "rapat.webm",
      "audio/webm;codecs=opus",
      {
        baseURL: "https://gw.example/v1/",
        model: "gpt-4o-mini",
        apiKey: "secret-key",
      },
      { fetchFn: fetchMock as unknown as typeof fetch, model: "whisper-1" },
    );

    expect(text).toBe("Hasil transkripsi rapat.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://gw.example/v1/audio/transcriptions");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer secret-key",
    );
    expect(init.body).toBeInstanceOf(FormData);
  });
});
