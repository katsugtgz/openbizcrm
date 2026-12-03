import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";

/**
 * Perekam voice note: alur rekam → pratinjau → kirim, dan umur URL objek
 * pratinjau (dibuat tepat sekali, dicabut saat diganti / dibuang / dilepas).
 * Aksi server menyentuh database, jadi diganti spy. MediaRecorder dan
 * getUserMedia tidak ada di jsdom, jadi dipalsukan.
 */
type PresignReply = {
  ok: boolean;
  uploadUrl?: string;
  fileId?: string;
  contentType?: string;
  error?: string;
};
type SendReply = { ok: boolean; error?: string; reupload?: boolean };
const wire = vi.hoisted(() => ({
  presignVoiceNoteAction: vi.fn<(fd: FormData) => Promise<PresignReply>>(
    async () => ({
      ok: true,
      uploadUrl: "https://r2.example/voice-note",
      fileId: "file-1",
      contentType: "audio/webm",
    }),
  ),
  sendVoiceNoteAction: vi.fn<(fd: FormData) => Promise<SendReply>>(
    async () => ({
      ok: true,
    }),
  ),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/app/(app)/obrolan/actions", () => ({
  presignVoiceNoteAction: wire.presignVoiceNoteAction,
  sendVoiceNoteAction: wire.sendVoiceNoteAction,
}));

import { VoiceRecorder } from "@/components/chat/voice-recorder";
import { VOICE_MAX_DURATION_SEC } from "@/components/chat/voice-format";

const MIC = "Rekam pesan suara";
const PREVIEW = "Pratinjau pesan suara";
const OBJECT_URL = "blob:voice-note";

/** MediaRecorder palsu; `stop()` menembakkan data lalu `stop` sebagai microtask. */
class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported: (mime: string) => boolean = (mime) =>
    mime === "audio/webm";
  mimeType: string;
  state: RecordingState = "inactive";
  timeslice: number | undefined;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(_stream: MediaStream, init?: MediaRecorderOptions) {
    this.mimeType = init?.mimeType ?? "audio/webm";
    FakeMediaRecorder.instances.push(this);
  }
  start(timeslice?: number) {
    this.state = "recording";
    this.timeslice = timeslice;
  }
  stop() {
    if (this.state === "inactive") throw new Error("InvalidStateError");
    this.state = "inactive";
    this.ondataavailable?.({
      data: new Blob(["audio"], { type: this.mimeType }),
    });
    queueMicrotask(() => this.onstop?.());
  }
}

const createObjectURL = vi.fn(() => OBJECT_URL);
const revokeObjectURL = vi.fn();
const getUserMedia = vi.fn<() => Promise<MediaStream>>();
const fetchMock = vi.fn<typeof fetch>();
const stopTrack = vi.fn();
const onSent = vi.fn();
const stream = {
  getTracks: () => [{ stop: stopTrack }],
} as unknown as MediaStream;

// Hanya timer interval, Date, dan rAF yang dipalsukan: act() React memakai
// setImmediate sungguhan untuk mengejar Promise.
const FAKED = [
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "Date",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  FakeMediaRecorder.instances = [];
  vi.useFakeTimers({ toFake: [...FAKED] });
  getUserMedia.mockResolvedValue(stream);
  fetchMock.mockResolvedValue({ ok: true, status: 200 } as Response);
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  delete (URL as { createObjectURL?: unknown }).createObjectURL;
  delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
});

const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const recorder = () => {
  const last = FakeMediaRecorder.instances.at(-1);
  if (!last) throw new Error("perekam belum dibuat");
  return last;
};

function renderRecorder(ui?: React.ReactElement) {
  const view = render(
    ui ?? <VoiceRecorder conversationId="c1" onSent={onSent} />,
  );
  // Pemeriksaan dukungan berjalan di callback rAF setelah paint.
  act(() => {
    vi.advanceTimersByTime(50);
  });
  return view;
}

async function startRecording(ui?: React.ReactElement) {
  renderRecorder(ui);
  await act(async () => {
    click(MIC);
  });
  return recorder();
}

async function stopRecording() {
  await act(async () => {
    click("Berhenti merekam");
  });
}

/** Hold the stop event: recorder is already inactive, preview not built yet. */
function holdStopEvent(active: FakeMediaRecorder) {
  const deliver = active.onstop!;
  let pending: (() => void) | undefined;
  active.onstop = () => {
    pending = deliver;
  };
  return {
    stop: vi.spyOn(active, "stop"),
    deliverStop: () =>
      act(async () => {
        pending?.();
      }),
  };
}

describe("VoiceRecorder", () => {
  it("idle: tombol mic tanpa panel pratinjau", () => {
    renderRecorder();
    expect(screen.getByRole("button", { name: MIC })).toHaveAttribute(
      "title",
      MIC,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("peramban tanpa MediaRecorder: tombol nonaktif berlabel tidak didukung", async () => {
    vi.stubGlobal("MediaRecorder", undefined);
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    renderRecorder();
    const button = screen.getByRole("button", {
      name: "Rekam pesan suara (tidak didukung)",
    });
    expect(button).toBeDisabled();
    expect(screen.queryByRole("button", { name: MIC })).toBeNull();
  });

  it("merekam: minta mikrofon, timer 250 ms, label durasi berjalan", async () => {
    const active = await startRecording();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(active.timeslice).toBe(250);
    expect(screen.getByRole("timer")).toHaveAccessibleName("Merekam 0:00");
    act(() => {
      vi.advanceTimersByTime(1_250);
    });
    expect(screen.getByRole("timer")).toHaveAccessibleName("Merekam 0:01");
    expect(screen.queryByRole("button", { name: MIC })).toBeNull();
  });

  it("berhenti: pratinjau non-modal dari tepat satu URL objek (StrictMode)", async () => {
    await startRecording(
      <React.StrictMode>
        <VoiceRecorder conversationId="c1" onSent={onSent} />
      </React.StrictMode>,
    );
    await stopRecording();
    // Satu URL untuk satu rekaman: updater tidak dijalankan dua kali.
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    const panel = screen.getByRole("dialog", { name: PREVIEW });
    // Panel dibuka tanpa showModal(): composer tetap bisa dipakai.
    expect(panel.tagName).toBe("DIALOG");
    expect(panel).toHaveAttribute("open");
    expect(panel).not.toHaveAttribute("aria-modal");
    const audio = screen.getByLabelText("Pratinjau rekaman");
    expect(audio).toHaveAttribute("src", OBJECT_URL);
    expect(screen.getByRole("button", { name: "Rekam ulang" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Kirim" })).toBeEnabled();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it(`berhenti otomatis di ${VOICE_MAX_DURATION_SEC} detik lalu menampilkan pratinjau`, async () => {
    const active = await startRecording();
    vi.setSystemTime(Date.now() + (VOICE_MAX_DURATION_SEC - 2) * 1000);
    await act(async () => {
      vi.advanceTimersByTime(2_100);
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(active.state).toBe("inactive");
    expect(screen.getByRole("dialog", { name: PREVIEW })).toBeInTheDocument();
    expect(screen.getByText(`10:00`)).toBeInTheDocument();
  });

  it("tick timer setelah berhenti otomatis tidak memanggil stop() lagi", async () => {
    const active = await startRecording();
    const held = holdStopEvent(active);
    vi.setSystemTime(Date.now() + (VOICE_MAX_DURATION_SEC - 2) * 1000);
    // Several ticks past the limit: the stop event only arrives afterwards.
    await act(async () => {
      vi.advanceTimersByTime(2_750);
    });

    expect(held.stop).toHaveBeenCalledTimes(1);
    await held.deliverStop();
    expect(screen.getByRole("dialog", { name: PREVIEW })).toBeInTheDocument();
  });

  it("Berhenti diketuk dua kali sebelum pratinjau muncul: stop() kedua diabaikan", async () => {
    const active = await startRecording();
    const held = holdStopEvent(active);
    await stopRecording();
    // The button stays mounted until the stop event arrives.
    await stopRecording();

    expect(held.stop).toHaveBeenCalledTimes(1);
    await held.deliverStop();
    expect(screen.getByRole("dialog", { name: PREVIEW })).toBeInTheDocument();
  });

  it("batal saat merekam: mikrofon dilepas, tanpa pratinjau, tanpa URL", async () => {
    await startRecording();
    await act(async () => {
      click("Batalkan rekaman");
    });
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: MIC })).toBeEnabled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("rekaman kosong: pesan kesalahan lalu kembali idle", async () => {
    const active = await startRecording();
    active.ondataavailable = () => {};
    await stopRecording();
    expect(toast.error).toHaveBeenCalledWith("Rekaman kosong — coba lagi.");
    expect(screen.getByRole("button", { name: MIC })).toBeEnabled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("Rekam ulang mencabut URL pratinjau dan kembali ke tombol mic", async () => {
    await startRecording();
    await stopRecording();
    click("Rekam ulang");
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(OBJECT_URL);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: MIC })).toBeEnabled();
  });

  it("komponen dilepas saat pratinjau tampil: URL dicabut", async () => {
    const { unmount } = renderRecorder();
    await act(async () => {
      click(MIC);
    });
    await stopRecording();
    unmount();
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(OBJECT_URL);
  });

  it("komponen dilepas saat merekam: trek mikrofon dihentikan", async () => {
    const { unmount } = renderRecorder();
    await act(async () => {
      click(MIC);
    });
    unmount();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("komponen dilepas saat merekam: stop yang menyusul tidak membuat URL pratinjau", async () => {
    const { unmount } = renderRecorder();
    await act(async () => {
      click(MIC);
    });
    const active = recorder();
    unmount();
    // Trek mikrofon sudah dilepas; perekam mengirim potongan terakhir lalu stop.
    await act(async () => {
      active.stop();
    });
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("klik mic dua kali saat izin belum dijawab: hanya satu perekaman", async () => {
    let grant: ((given: MediaStream) => void) | undefined;
    getUserMedia.mockImplementationOnce(
      () => new Promise<MediaStream>((resolve) => (grant = resolve)),
    );
    renderRecorder();
    await act(async () => {
      click(MIC);
      click(MIC);
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await act(async () => {
      grant?.(stream);
    });

    expect(FakeMediaRecorder.instances).toHaveLength(1);
    expect(recorder().state).toBe("recording");
    await stopRecording();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: PREVIEW })).toBeInTheDocument();
  });

  it("komponen dilepas saat izin mikrofon belum dijawab: mikrofon dilepas begitu izin diberikan", async () => {
    let grant: ((given: MediaStream) => void) | undefined;
    getUserMedia.mockImplementationOnce(
      () => new Promise<MediaStream>((resolve) => (grant = resolve)),
    );
    const { unmount } = renderRecorder();
    await act(async () => {
      click(MIC);
    });
    unmount();
    await act(async () => {
      grant?.(stream);
    });

    expect(FakeMediaRecorder.instances).toHaveLength(0);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("kirim: presign → PUT → kirim dengan field yang sama, lalu onSent", async () => {
    await startRecording();
    act(() => {
      vi.advanceTimersByTime(3_250);
    });
    await stopRecording();
    await act(async () => {
      click("Kirim");
    });

    const presignForm = wire.presignVoiceNoteAction.mock.calls[0][0];
    expect(presignForm.get("fileName")).toMatch(/^voice-note-\d+\.webm$/);
    expect(presignForm.get("mimeType")).toBe("audio/webm");
    expect(presignForm.get("sizeBytes")).toBe("5");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://r2.example/voice-note");
    expect(init?.method).toBe("PUT");
    expect(init?.headers).toEqual({ "Content-Type": "audio/webm" });
    expect((init?.body as Blob).size).toBe(5);

    const sendForm = wire.sendVoiceNoteAction.mock.calls[0][0];
    expect(sendForm.get("conversationId")).toBe("c1");
    expect(sendForm.get("fileId")).toBe("file-1");
    expect(sendForm.get("durationSec")).toBe("3");
    expect(sendForm.get("clientMsgId")).toEqual(expect.any(String));

    expect(onSent).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(OBJECT_URL);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("presign gagal: pesan kesalahan tampil dan pratinjau tetap bisa dikirim ulang", async () => {
    wire.presignVoiceNoteAction.mockResolvedValueOnce({
      ok: false,
      error: "Gagal menyiapkan unggahan audio.",
    });
    await startRecording();
    await stopRecording();
    await act(async () => {
      click("Kirim");
    });
    expect(toast.error).toHaveBeenCalledWith(
      "Gagal menyiapkan unggahan audio.",
    );
    expect(screen.getByRole("dialog", { name: PREVIEW })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Kirim" })).toBeEnabled();
    expect(wire.sendVoiceNoteAction).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it("Kirim ulang setelah kegagalan kirim memakai kunci dan fileId yang sama, tanpa unggah ulang", async () => {
    await startRecording();
    await stopRecording();
    wire.sendVoiceNoteAction.mockResolvedValueOnce({
      ok: false,
      error: "Gagal mengirim pesan suara.",
    });
    await act(async () => {
      click("Kirim");
    });
    await act(async () => {
      click("Kirim");
    });

    // The first attempt may already be stored on the server: the same key
    // and file make the second attempt a no-op there, not a second message.
    const [first, second] = wire.sendVoiceNoteAction.mock.calls.map(
      ([fd]) => fd,
    );
    expect(second.get("clientMsgId")).toBe(first.get("clientMsgId"));
    expect(second.get("fileId")).toBe(first.get("fileId"));
    expect(wire.presignVoiceNoteAction).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it("unggahan gagal: Kirim ulang mengunggah ulang, dan rekaman baru memakai kunci baru", async () => {
    await startRecording();
    await stopRecording();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 502 } as Response);
    await act(async () => {
      click("Kirim");
    });
    expect(wire.sendVoiceNoteAction).not.toHaveBeenCalled();
    wire.presignVoiceNoteAction.mockResolvedValueOnce({
      ok: true,
      uploadUrl: "https://r2.example/voice-note",
      fileId: "file-2",
      contentType: "audio/webm",
    });
    await act(async () => {
      click("Kirim");
    });
    const retried = wire.sendVoiceNoteAction.mock.calls[0][0];
    expect(retried.get("fileId")).toBe("file-2");

    // A different recording is not a retry of this one.
    await act(async () => {
      click(MIC);
    });
    await stopRecording();
    await act(async () => {
      click("Kirim");
    });
    const next = wire.sendVoiceNoteAction.mock.calls[1][0];
    expect(next.get("clientMsgId")).not.toBe(retried.get("clientMsgId"));
  });

  it("server reports the upload gone: the next Kirim presigns and uploads again but keeps the key", async () => {
    await startRecording();
    await stopRecording();
    wire.sendVoiceNoteAction.mockResolvedValueOnce({
      ok: false,
      error: "File tidak ditemukan.",
      reupload: true,
    });
    await act(async () => {
      click("Kirim");
    });
    expect(toast.error).toHaveBeenCalledWith("File tidak ditemukan.");
    wire.presignVoiceNoteAction.mockResolvedValueOnce({
      ok: true,
      uploadUrl: "https://r2.example/voice-note-2",
      fileId: "file-2",
      contentType: "audio/webm",
    });
    await act(async () => {
      click("Kirim");
    });

    // The failed attempt never reached the message transaction, so only the
    // dead fileId is replaced; the key stays.
    const [first, second] = wire.sendVoiceNoteAction.mock.calls.map(
      ([fd]) => fd,
    );
    expect(first.get("fileId")).toBe("file-1");
    expect(second.get("fileId")).toBe("file-2");
    expect(second.get("clientMsgId")).toBe(first.get("clientMsgId"));
    expect(wire.presignVoiceNoteAction).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("https://r2.example/voice-note-2");
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it("perekam bertipe mp4 (Safari): nama berkas, MIME, dan Content-Type ikut perekam, bukan webm", async () => {
    // Fixture lain memakai audio/webm di semua tempat, jadi regresi yang
    // meng-hardcode webm tidak ketahuan; di sini perekamnya mp4.
    FakeMediaRecorder.isTypeSupported = (mime) => mime === "audio/mp4";
    try {
      wire.presignVoiceNoteAction.mockResolvedValueOnce({
        ok: true,
        uploadUrl: "https://r2.example/voice-note",
        fileId: "file-1",
        contentType: "audio/mp4",
      });
      await startRecording();
      await stopRecording();
      await act(async () => {
        click("Kirim");
      });

      const presignForm = wire.presignVoiceNoteAction.mock.calls[0][0];
      expect(presignForm.get("fileName")).toMatch(/^voice-note-\d+\.m4a$/);
      expect(String(presignForm.get("mimeType")).split(";")[0]).toBe(
        "audio/mp4",
      );
      expect(fetchMock.mock.calls[0][1]?.headers).toEqual({
        "Content-Type": "audio/mp4",
      });
      expect(wire.sendVoiceNoteAction).toHaveBeenCalledTimes(1);
    } finally {
      FakeMediaRecorder.isTypeSupported = (mime) => mime === "audio/webm";
    }
  });
});
