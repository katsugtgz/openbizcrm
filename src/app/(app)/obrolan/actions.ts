"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import {
  ChatError,
  VoiceReuploadError,
  createGroup,
  openDirect,
  presignVoiceNote,
  sendMessage,
  sendVoiceNote,
} from "@/lib/chat/service";
import { VoiceValidationError } from "@/lib/chat/voice-validation";
import { DriveConfigError, DriveError } from "@/lib/drive/service";
import { NotFoundError, OrgScopeError } from "@/lib/org-scope";

export interface ActionResult {
  ok: boolean;
  error?: string;
  message?: string;
  /**
   * true when the voice note upload no longer exists on the server: the
   * fileId the client holds is dead, the next Kirim must presign + re-upload.
   */
  reupload?: boolean;
  /** Presigned PUT voice note saat presign berhasil (pola cloud). */
  uploadUrl?: string;
  fileId?: string;
  contentType?: string;
}

/**
 * Auth boundary: WorkOS session IDs -> internal UUIDs (pola akuntansi/actions.ts).
 */
async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) throw new Error("Tidak ada organisasi aktif.");
  return { user, ...ids };
}

function fail(error: unknown): ActionResult {
  return {
    ok: false,
    error: error instanceof Error ? error.message : "Gagal.",
  };
}

export async function openDirectAction(
  formData: FormData,
): Promise<ActionResult & { conversationId?: string }> {
  const { userId, orgId } = await requireSession();
  const otherUserId = String(formData.get("otherUserId") ?? "").trim();
  let conversationId: string;
  try {
    conversationId = (await openDirect(userId, orgId, otherUserId))
      .conversationId;
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/obrolan");
  return { ok: true, conversationId };
}

export async function createGroupAction(
  formData: FormData,
): Promise<ActionResult & { conversationId?: string }> {
  const { userId, orgId } = await requireSession();
  const name = String(formData.get("name") ?? "").trim();
  let memberUserIds: string[] = [];
  try {
    memberUserIds = JSON.parse(
      String(formData.get("memberUserIds") ?? "[]"),
    ) as string[];
  } catch {
    return { ok: false, error: "Daftar anggota tidak valid." };
  }
  let conversationId: string;
  try {
    conversationId = (await createGroup(userId, orgId, { name, memberUserIds }))
      .id;
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/obrolan");
  return { ok: true, conversationId };
}

export async function sendMessageAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const conversationId = String(formData.get("conversationId") ?? "").trim();
  const body = String(formData.get("body") ?? "");
  const clientMsgId =
    String(formData.get("clientMsgId") ?? "").trim() || undefined;
  try {
    await sendMessage(userId, orgId, conversationId, body, { clientMsgId });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/obrolan");
  return { ok: true };
}

/** Presign unggah voice note (SPEC #62). */
export async function presignVoiceNoteAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const fileName = String(formData.get("fileName") ?? "");
  const mimeType = String(formData.get("mimeType") ?? "");
  const sizeBytes = Number(formData.get("sizeBytes") ?? "0");
  try {
    const result = await presignVoiceNote(userId, orgId, {
      fileName,
      mimeType,
      sizeBytes,
    });
    return {
      ok: true,
      uploadUrl: result.uploadUrl,
      fileId: result.fileId,
      contentType: result.contentType,
    };
  } catch (error) {
    return failVoice(error);
  }
}

/** Kirim voice note lewat service obrolan (idempoten per clientMsgId). */
export async function sendVoiceNoteAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const conversationId = String(formData.get("conversationId") ?? "").trim();
  const fileId = String(formData.get("fileId") ?? "").trim();
  const durationSec = Number(formData.get("durationSec") ?? "0");
  const clientMsgId = String(formData.get("clientMsgId") ?? "").trim();
  try {
    await sendVoiceNote(userId, orgId, {
      conversationId,
      fileId,
      durationSec,
      clientMsgId,
    });
  } catch (error) {
    if (error instanceof VoiceReuploadError) {
      return { ok: false, error: error.message, reupload: true };
    }
    return failVoice(error);
  }
  revalidatePath("/obrolan");
  return { ok: true };
}

function failVoice(error: unknown): ActionResult {
  if (
    error instanceof VoiceValidationError ||
    error instanceof ChatError ||
    error instanceof DriveError ||
    error instanceof DriveConfigError ||
    error instanceof NotFoundError ||
    error instanceof OrgScopeError
  ) {
    return { ok: false, error: error.message };
  }
  console.error("[obrolan] voice note gagal:", error);
  return { ok: false, error: "Terjadi kesalahan. Coba lagi." };
}
