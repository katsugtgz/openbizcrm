import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Thin action boundary tests for obrolan/actions.ts: verifies FormData parsing,
 * service delegation, revalidation, and domain error -> ActionResult mapping
 * (including `reupload: true` only on VoiceReuploadError) without DB mocks.
 */

const fake = vi.hoisted(() => ({
  sessionUser: { id: "workos-user-1" },
  ids: {
    userId: "22222222-2222-4222-8222-222222222222",
    orgId: "11111111-1111-4111-8111-111111111111",
    role: "member" as const,
  },
  revalidatePath: vi.fn(),
  presignVoiceNote: vi.fn(),
  sendVoiceNote: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: fake.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  session: { getSession: async () => fake.sessionUser },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: async () => fake.ids,
}));
vi.mock("@/lib/chat/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chat/service")>()),
  presignVoiceNote: fake.presignVoiceNote,
  sendVoiceNote: fake.sendVoiceNote,
}));

import { ChatError, VoiceReuploadError } from "@/lib/chat/service";
import { VoiceValidationError } from "@/lib/chat/voice-validation";
import { DriveConfigError } from "@/lib/drive/service";
import { NotFoundError } from "@/lib/org-scope";
import { presignVoiceNoteAction, sendVoiceNoteAction } from "./actions";

const sendForm = () => {
  const fd = new FormData();
  fd.set("conversationId", "55555555-5555-4555-8555-555555555555");
  fd.set("fileId", "file-1");
  fd.set("durationSec", "3");
  fd.set("clientMsgId", "voice-1");
  return fd;
};

const presignForm = () => {
  const fd = new FormData();
  fd.set("fileName", "voice-note-1.webm");
  fd.set("mimeType", "audio/webm");
  fd.set("sizeBytes", "2048");
  return fd;
};

beforeEach(() => {
  fake.revalidatePath.mockReset();
  fake.presignVoiceNote.mockReset();
  fake.sendVoiceNote.mockReset();
});

describe("presignVoiceNoteAction", () => {
  it("delegates to presignVoiceNote and returns signed upload metadata", async () => {
    fake.presignVoiceNote.mockResolvedValueOnce({
      fileId: "file-1",
      uploadUrl: "https://r2.example/put",
      key: "org/1/voice-note-1.webm",
      contentType: "audio/webm",
      expiresInSeconds: 900,
    });

    await expect(presignVoiceNoteAction(presignForm())).resolves.toEqual({
      ok: true,
      uploadUrl: "https://r2.example/put",
      fileId: "file-1",
      contentType: "audio/webm",
    });
    expect(fake.presignVoiceNote).toHaveBeenCalledWith(
      fake.ids.userId,
      fake.ids.orgId,
      {
        fileName: "voice-note-1.webm",
        mimeType: "audio/webm",
        sizeBytes: 2048,
      },
    );
  });

  it("maps VoiceValidationError and DriveConfigError without exposing stack traces", async () => {
    fake.presignVoiceNote.mockRejectedValueOnce(
      new VoiceValidationError("Format audio tidak didukung."),
    );
    await expect(presignVoiceNoteAction(presignForm())).resolves.toStrictEqual({
      ok: false,
      error: "Format audio tidak didukung.",
    });

    fake.presignVoiceNote.mockRejectedValueOnce(
      new DriveConfigError("Konfigurasi drive (R2) belum lengkap."),
    );
    await expect(presignVoiceNoteAction(presignForm())).resolves.toStrictEqual({
      ok: false,
      error: "Konfigurasi drive (R2) belum lengkap.",
    });
  });
});

describe("sendVoiceNoteAction", () => {
  it("delegates to sendVoiceNote and revalidates /obrolan on success", async () => {
    fake.sendVoiceNote.mockResolvedValueOnce({ id: "msg-1" });

    await expect(sendVoiceNoteAction(sendForm())).resolves.toEqual({
      ok: true,
    });
    expect(fake.sendVoiceNote).toHaveBeenCalledWith(
      fake.ids.userId,
      fake.ids.orgId,
      {
        conversationId: "55555555-5555-4555-8555-555555555555",
        fileId: "file-1",
        durationSec: 3,
        clientMsgId: "voice-1",
      },
    );
    expect(fake.revalidatePath).toHaveBeenCalledWith("/obrolan");
  });

  it("tells the client to upload again when sendVoiceNote throws VoiceReuploadError", async () => {
    fake.sendVoiceNote.mockRejectedValueOnce(
      new VoiceReuploadError("Ukuran objek tidak sesuai reservasi. Silakan unggah ulang."),
    );

    await expect(sendVoiceNoteAction(sendForm())).resolves.toEqual({
      ok: false,
      error: "Ukuran objek tidak sesuai reservasi. Silakan unggah ulang.",
      reupload: true,
    });
    expect(fake.revalidatePath).not.toHaveBeenCalled();
  });

  it("does not tell the client to upload again on setup or domain errors and still shows their message", async () => {
    fake.sendVoiceNote.mockRejectedValueOnce(
      new DriveConfigError("Konfigurasi drive (R2) belum lengkap."),
    );
    // toStrictEqual: a `reupload` key set to undefined fails here too.
    await expect(sendVoiceNoteAction(sendForm())).resolves.toStrictEqual({
      ok: false,
      error: "Konfigurasi drive (R2) belum lengkap.",
    });

    fake.sendVoiceNote.mockRejectedValueOnce(
      new ChatError("Anda bukan anggota percakapan ini."),
    );
    await expect(sendVoiceNoteAction(sendForm())).resolves.toStrictEqual({
      ok: false,
      error: "Anda bukan anggota percakapan ini.",
    });

    fake.sendVoiceNote.mockRejectedValueOnce(
      new NotFoundError("Percakapan tidak ditemukan."),
    );
    await expect(sendVoiceNoteAction(sendForm())).resolves.toStrictEqual({
      ok: false,
      error: "Percakapan tidak ditemukan.",
    });
  });

  it("returns generic Indonesian error for unexpected failures", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      fake.sendVoiceNote.mockRejectedValueOnce(new Error("pg connection lost"));
      await expect(sendVoiceNoteAction(sendForm())).resolves.toStrictEqual({
        ok: false,
        error: "Terjadi kesalahan. Coba lagi.",
      });
      expect(errSpy).toHaveBeenCalledTimes(1);
    } finally {
      errSpy.mockRestore();
    }
  });
});
