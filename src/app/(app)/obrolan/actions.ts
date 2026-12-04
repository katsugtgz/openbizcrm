"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  chatMessages,
  chatVoiceNotes,
  driveFiles,
  type DriveFile,
} from "@/db/schema";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import {
  ChatError,
  createGroup,
  listMembers,
  listMessages,
  openDirect,
  requireConversation,
  requireMember,
  sendMessage,
} from "@/lib/chat/service";
import { publishChatMessage } from "@/lib/chat/realtime";
import {
  ConfigError,
  DriveError,
  confirmUpload,
  presignUpload,
} from "@/lib/drive/service";
import { isUuid } from "@/app/api/_lib/guards";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";
import {
  VoiceValidationError,
  assertVoiceMime,
  assertVoiceSize,
  clampVoiceDuration,
  voiceBodyText,
} from "@/components/chat/voice-format";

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
  if (!ids) throw new ValidationError("Tidak ada organisasi aktif.");
  return { user, ...ids };
}

function fail(error: unknown): ActionResult {
  return {
    ok: false,
    error: safeActionError(error, "Gagal."),
  };
}

export async function openDirectAction(
  formData: FormData,
): Promise<ActionResult & { conversationId?: string }> {
  const { userId, orgId } = await requireSession();
  const otherUserId = String(formData.get("otherUserId") ?? "").trim();
  let conversationId: string;
  try {
    if (!isUuid(otherUserId)) {
      throw new ValidationError("Pengguna tujuan tidak valid.");
    }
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
    const parsed: unknown = JSON.parse(
      String(formData.get("memberUserIds") ?? "[]"),
    );
    if (
      !Array.isArray(parsed) ||
      parsed.some((id) => typeof id !== "string" || !isUuid(id))
    ) {
      throw new ValidationError("Daftar anggota tidak valid.");
    }
    memberUserIds = parsed;
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof ValidationError
          ? error.message
          : "Daftar anggota tidak valid.",
    };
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
    if (!isUuid(conversationId)) {
      throw new ValidationError("Percakapan tidak valid.");
    }
    await sendMessage(userId, orgId, conversationId, body, { clientMsgId });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/obrolan");
  return { ok: true };
}

/**
 * Presign unggah voice note (SPEC #62): validasi audio dulu, lalu reservasi
 * baris drive_files (kuota ikut dihitung drive). folderId null — voice note
 * tampil di Cloud root (follow-up: folder khusus + sembunyikan dari list).
 */
export async function presignVoiceNoteAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const fileName = String(formData.get("fileName") ?? "");
  const mimeType = String(formData.get("mimeType") ?? "");
  const sizeBytes = Number(formData.get("sizeBytes") ?? "0");
  try {
    const safeMime = assertVoiceMime(mimeType);
    assertVoiceSize(sizeBytes);
    const result = await presignUpload(
      userId,
      orgId,
      fileName,
      safeMime,
      sizeBytes,
      null,
    );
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

/**
 * Kirim voice note: konfirmasi objek R2 (HEAD size ala confirmUpload),
 * lalu sisip pesan + baris chat_voice_notes dalam SATU tx. Idempotensi
 * cermin sendMessage: kunci klien WAJIB; retry kunci-sama menempelkan
 * voice yang hilang (kegagalan parsial) atau no-op sukses.
 */
export async function sendVoiceNoteAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const conversationId = String(formData.get("conversationId") ?? "").trim();
  const fileId = String(formData.get("fileId") ?? "").trim();
  const durationSec = clampVoiceDuration(
    Number(formData.get("durationSec") ?? "0"),
  );
  const clientMsgId = String(formData.get("clientMsgId") ?? "").trim();
  try {
    if (!isUuid(conversationId)) {
      throw new VoiceValidationError("Percakapan tak valid.");
    }
    if (!isUuid(fileId)) {
      throw new VoiceValidationError("Berkas audio tak valid.");
    }
    if (!clientMsgId || clientMsgId.length > 64) {
      throw new VoiceValidationError("Kunci idempotensi tidak valid.");
    }
    await requireOrgRole(userId, orgId, "member");
    // H10: Verify conversation belongs to active orgId BEFORE confirming upload
    // so an org switch before Send never commits Org A audio into Org B Drive root.
    await requireConversation(orgId, conversationId);
    await requireMember(conversationId, userId);

    // M14: Verify file exists in active org AND is owned by userId BEFORE
    // side-effectful confirmUpload (prevents UUID state oracle & cross-user confirm/delete).
    const [pendingFile] = await db
      .select({
        id: driveFiles.id,
        uploadedBy: driveFiles.uploadedBy,
      })
      .from(driveFiles)
      .where(and(eq(driveFiles.id, fileId), eq(driveFiles.orgId, orgId)))
      .limit(1);
    if (!pendingFile || pendingFile.uploadedBy !== userId) {
      throw new VoiceValidationError("Berkas audio tidak valid.");
    }

    // Verifikasi objek + flip confirmed (gagal = DriveError/ConfigError).
    let file: DriveFile;
    try {
      file = await confirmUpload(userId, orgId, fileId);
    } catch (error) {
      // The reservation is gone (cleaned up because it expired, or because
      // the object size differs): the reupload signal makes the client
      // presign + upload again on the next Kirim. Without this the client
      // uses a dead fileId on every Kirim. Failing here happens before the
      // message transaction, so this attempt has stored nothing for its
      // client key.
      if (error instanceof NotFoundError || error instanceof DriveError) {
        return { ok: false, error: error.message, reupload: true };
      }
      throw error;
    }
    // Lampirkan hanya berkas milik pengirim (cegah comot fileId orang).
    if (file.uploadedBy !== userId) {
      throw new VoiceValidationError("Berkas audio tidak valid.");
    }
    assertVoiceMime(file.mimeType);
    assertVoiceSize(file.sizeBytes);

    const body = voiceBodyText(durationSec);
    const { msg, inserted } = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`chat-msg:${conversationId}`}))`,
      );
      const [fresh] = await tx
        .insert(chatMessages)
        .values({ conversationId, orgId, userId, body, clientMsgId })
        .onConflictDoNothing({
          target: [chatMessages.conversationId, chatMessages.clientMsgId],
        })
        .returning();
      let msg = fresh;
      let inserted = true;
      if (!msg) {
        // Retry kunci-sama: pemenang harus milik + isi sama (pola service).
        const [winner] = await tx
          .select()
          .from(chatMessages)
          .where(
            and(
              eq(chatMessages.conversationId, conversationId),
              eq(chatMessages.clientMsgId, clientMsgId),
            ),
          )
          .limit(1);
        if (!winner || winner.userId !== userId || winner.body !== body) {
          throw new ChatError("Pesan gagal dikirim, coba lagi.");
        }
        msg = winner;
        inserted = false;
      }
      // Tempel voice (no-op bila retry penuh; mismatch bila audio diganti
      // sambil memakai ulang kunci — kelas error sama dgn teks-edit).
      const [voice] = await tx
        .insert(chatVoiceNotes)
        .values({
          orgId,
          messageId: msg.id,
          fileId: file.id,
          durationSec,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
        })
        .onConflictDoNothing({
          target: [chatVoiceNotes.messageId],
        })
        .returning();
      if (!voice) {
        const [existing] = await tx
          .select({ fileId: chatVoiceNotes.fileId })
          .from(chatVoiceNotes)
          .where(eq(chatVoiceNotes.messageId, msg.id))
          .limit(1);
        if (!existing || existing.fileId !== file.id) {
          throw new ChatError("Pesan gagal dikirim, coba lagi.");
        }
      } else {
        await recordAudit(
          {
            orgId,
            userId,
            action: "chat.message.send",
            entity: "chat_message",
            entityId: msg.id,
            metadata: { conversationId, voice: true },
          },
          tx,
        );
      }
      return { msg, inserted };
    });
    if (inserted) {
      void publishChatMessage({
        conversationId,
        orgId,
        messageId: msg.id,
        userId,
        body: msg.body,
        createdAt: msg.createdAt.toISOString(),
      });
    }
  } catch (error) {
    return failVoice(error);
  }
  revalidatePath("/obrolan");
  return { ok: true };
}

function failVoice(error: unknown): ActionResult {
  if (error instanceof VoiceValidationError) {
    return { ok: false, error: error.message };
  }
  if (
    error instanceof ChatError ||
    error instanceof DriveError ||
    error instanceof ConfigError
  ) {
    return {
      ok: false,
      error: safeActionError(error, "Terjadi kesalahan. Coba lagi."),
    };
  }
  return {
    ok: false,
    error: safeActionError(error, "Terjadi kesalahan. Coba lagi."),
  };
}

export async function listMessagesAction(conversationId: string) {
  const { userId, orgId } = await requireSession();
  if (!isUuid(conversationId)) return [];
  return listMessages(userId, orgId, conversationId);
}

export async function listMembersAction(conversationId: string) {
  const { userId, orgId } = await requireSession();
  if (!isUuid(conversationId)) return [];
  return listMembers(userId, orgId, conversationId);
}
