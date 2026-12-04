import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * sendVoiceNoteAction without a database or R2. confirmUpload is a mock that
 * rejects the way the real one does once the reserved upload is gone. The
 * modules exporting error classes are partial mocks: the classes stay real,
 * so the action's instanceof checks run against the classes the service
 * throws.
 */

const fake = vi.hoisted(() => ({
  sessionUser: { id: "workos-user-1" },
  ids: {
    userId: "22222222-2222-4222-8222-222222222222",
    orgId: "11111111-1111-4111-8111-111111111111",
  },
  requireConversation: vi.fn(),
  confirmUpload: vi.fn(),
  pendingFile: {
    id: "00000000-0000-4000-8000-000000000011",
    uploadedBy: "22222222-2222-4222-8222-222222222222",
  } as { id: string; uploadedBy: string } | null,
}));

vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (fake.pendingFile ? [fake.pendingFile] : []),
        }),
      }),
    }),
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  session: { getSession: async () => fake.sessionUser },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: async () => fake.ids,
}));
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: vi.fn(),
}));
vi.mock("@/lib/chat/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chat/service")>()),
  requireConversation: fake.requireConversation,
  requireMember: vi.fn(),
}));
vi.mock("@/lib/chat/realtime", () => ({ publishChatMessage: vi.fn() }));
vi.mock("@/lib/drive/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/drive/service")>()),
  confirmUpload: fake.confirmUpload,
}));

import { NotFoundError } from "@/lib/org-scope";
import { ConfigError, DriveError } from "@/lib/drive/service";
import { sendVoiceNoteAction } from "./actions";

const sendForm = (fileId = "00000000-0000-4000-8000-000000000011") => {
  const fd = new FormData();
  fd.set("conversationId", "55555555-5555-4555-8555-555555555555");
  fd.set("fileId", fileId);
  fd.set("durationSec", "3");
  fd.set("clientMsgId", "voice-1");
  return fd;
};

beforeEach(() => {
  fake.requireConversation.mockReset();
  fake.requireConversation.mockResolvedValue({
    id: "55555555-5555-4555-8555-555555555555",
  });
  fake.confirmUpload.mockReset();
  fake.pendingFile = {
    id: "00000000-0000-4000-8000-000000000011",
    uploadedBy: fake.ids.userId,
  };
});

describe("sendVoiceNoteAction", () => {
  it("tells the client to upload again when the reservation no longer exists", async () => {
    fake.confirmUpload.mockRejectedValueOnce(
      new NotFoundError("File tidak ditemukan."),
    );
    await expect(sendVoiceNoteAction(sendForm())).resolves.toEqual({
      ok: false,
      error: "File tidak ditemukan.",
      reupload: true,
    });
  });

  it("tells the client to upload again when confirmUpload removed the reservation after a size mismatch", async () => {
    fake.confirmUpload.mockRejectedValueOnce(
      new DriveError(
        "Ukuran objek tidak sesuai reservasi. Silakan unggah ulang.",
      ),
    );
    await expect(sendVoiceNoteAction(sendForm())).resolves.toEqual({
      ok: false,
      error: "Ukuran objek tidak sesuai reservasi. Silakan unggah ulang.",
      reupload: true,
    });
  });

  it("does not tell the client to upload again on a setup error and still shows its message", async () => {
    fake.confirmUpload.mockRejectedValueOnce(
      new ConfigError("Konfigurasi drive (R2) belum lengkap."),
    );
    // toStrictEqual: a `reupload` key set to undefined fails here too.
    await expect(sendVoiceNoteAction(sendForm())).resolves.toStrictEqual({
      ok: false,
      error: "Konfigurasi drive (R2) belum lengkap.",
    });
  });

  it("rejects a non-UUID fileId cleanly before touching drive", async () => {
    await expect(
      sendVoiceNoteAction(sendForm("not-a-uuid")),
    ).resolves.toStrictEqual({
      ok: false,
      error: "Berkas audio tak valid.",
    });
    expect(fake.confirmUpload).not.toHaveBeenCalled();
  });

  it("H10: rejects cross-org conversation before calling confirmUpload", async () => {
    fake.requireConversation.mockRejectedValueOnce(
      new NotFoundError("Percakapan tidak ditemukan."),
    );
    const res = await sendVoiceNoteAction(sendForm());
    expect(res.ok).toBe(false);
    expect(fake.confirmUpload).not.toHaveBeenCalled();
  });

  it("M14: rejects unowned or missing driveFile before calling confirmUpload", async () => {
    fake.pendingFile = {
      id: "00000000-0000-4000-8000-000000000011",
      uploadedBy: "99999999-9999-4999-8999-999999999999",
    };
    const res = await sendVoiceNoteAction(sendForm());
    expect(res).toStrictEqual({
      ok: false,
      error: "Berkas audio tidak valid.",
    });
    expect(fake.confirmUpload).not.toHaveBeenCalled();
  });
});
