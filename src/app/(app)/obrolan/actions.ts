"use server";

import {
  runAction,
  type ActionResult as BaseActionResult,
} from "@/lib/action-gate";
import {
  VoiceReuploadError,
  createGroup,
  openDirect,
  presignVoiceNote,
  sendMessage,
  sendVoiceNote,
} from "@/lib/chat/service";
import { ValidationError } from "@/lib/safe-redirect-error";

export type ActionResult = BaseActionResult & {
  /**
   * true when the voice note upload no longer exists on the server: the
   * fileId the client holds is dead, the next Kirim must presign + re-upload.
   */
  reupload?: boolean;
  /** Presigned PUT voice note saat presign berhasil (pola cloud). */
  uploadUrl?: string;
  fileId?: string;
  contentType?: string;
};

export async function openDirectAction(
  formData: FormData,
): Promise<ActionResult & { conversationId?: string }> {
  const otherUserId = String(formData.get("otherUserId") ?? "").trim();
  return runAction(
    { scope: "obrolan", revalidate: "/obrolan" },
    async ({ userId, orgId }) => {
      const { conversationId } = await openDirect(userId, orgId, otherUserId);
      return { conversationId };
    },
  );
}

export async function createGroupAction(
  formData: FormData,
): Promise<ActionResult & { conversationId?: string }> {
  const name = String(formData.get("name") ?? "").trim();
  const rawMembers = String(formData.get("memberUserIds") ?? "[]");
  return runAction(
    { scope: "obrolan", revalidate: "/obrolan" },
    async ({ userId, orgId }) => {
      let memberUserIds: string[];
      try {
        memberUserIds = JSON.parse(rawMembers) as string[];
      } catch {
        throw new ValidationError("Daftar anggota tidak valid.");
      }
      const { id } = await createGroup(userId, orgId, { name, memberUserIds });
      return { conversationId: id };
    },
  );
}

export async function sendMessageAction(
  formData: FormData,
): Promise<ActionResult> {
  const conversationId = String(formData.get("conversationId") ?? "").trim();
  const body = String(formData.get("body") ?? "");
  const clientMsgId =
    String(formData.get("clientMsgId") ?? "").trim() || undefined;
  return runAction(
    { scope: "obrolan", revalidate: "/obrolan" },
    async ({ userId, orgId }) => {
      await sendMessage(userId, orgId, conversationId, body, { clientMsgId });
    },
  );
}

/** Presign unggah voice note (SPEC #62). */
export async function presignVoiceNoteAction(
  formData: FormData,
): Promise<ActionResult> {
  const fileName = String(formData.get("fileName") ?? "");
  const mimeType = String(formData.get("mimeType") ?? "");
  const sizeBytes = Number(formData.get("sizeBytes") ?? "0");
  return runAction({ scope: "obrolan" }, async ({ userId, orgId }) => {
    const result = await presignVoiceNote(userId, orgId, {
      fileName,
      mimeType,
      sizeBytes,
    });
    return {
      uploadUrl: result.uploadUrl,
      fileId: result.fileId,
      contentType: result.contentType,
    };
  });
}

/** Kirim voice note lewat service obrolan (idempoten per clientMsgId). */
export async function sendVoiceNoteAction(
  formData: FormData,
): Promise<ActionResult> {
  const conversationId = String(formData.get("conversationId") ?? "").trim();
  const fileId = String(formData.get("fileId") ?? "").trim();
  const durationSec = Number(formData.get("durationSec") ?? "0");
  const clientMsgId = String(formData.get("clientMsgId") ?? "").trim();
  return runAction(
    {
      scope: "obrolan",
      revalidate: "/obrolan",
      onError: (error) =>
        error instanceof VoiceReuploadError
          ? { ok: false, error: error.message, reupload: true }
          : undefined,
    },
    async ({ userId, orgId }) => {
      await sendVoiceNote(userId, orgId, {
        conversationId,
        fileId,
        durationSec,
        clientMsgId,
      });
    },
  );
}
