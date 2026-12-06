/**
 * Server helpers voice note (SPEC #62): peta messageId -> URL putar.
 * URL di-presign per render (GET 15 mnt) — tak pernah disimpan di DB.
 */
import { and, eq, inArray } from "drizzle-orm";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { db } from "@/db";
import { chatVoiceNotes, driveFiles } from "@/db/schema";
import { requireOrgRole } from "@/lib/org-scope";
import { requireConversation, requireMember } from "@/lib/chat/service";

export class VoiceConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceConfigError";
  }
}

const VOICE_GET_TTL_SECONDS = 900;

function requireVoiceStorage(): { bucket: string; client: S3Client } {
  // Kredensial sama dengan drive (satu bucket R2) — tanpa ini halaman
  // tetap render, hanya pemutar disembunyikan (degradasi anggun).
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw new VoiceConfigError(
      "Konfigurasi storage (R2) belum lengkap — pesan suara tak bisa diputar.",
    );
  }
  return {
    bucket,
    client: new S3Client({
      region: "auto",
      endpoint:
        process.env.S3_ENDPOINT ||
        `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
    }),
  };
}

export interface VoiceAttachment {
  url: string;
  durationSec: number;
}

/**
 * Lampiran suara untuk pesan-pesan percakapan. Hanya file confirmed milik
 * org yang sama; tanpa R2 = peta kosong (bukan 500 — body teks tetap ada).
 */
export async function voiceAttachmentsForMessages(
  userId: string,
  orgId: string,
  conversationId: string,
  messageIds: string[],
): Promise<Map<string, VoiceAttachment>> {
  const empty = new Map<string, VoiceAttachment>();
  if (messageIds.length === 0) return empty;
  await requireOrgRole(userId, orgId, "member");
  await requireConversation(orgId, conversationId);
  await requireMember(conversationId, userId);

  const rows = await db
    .select({
      messageId: chatVoiceNotes.messageId,
      durationSec: chatVoiceNotes.durationSec,
      key: driveFiles.key,
      mimeType: driveFiles.mimeType,
    })
    .from(chatVoiceNotes)
    .innerJoin(driveFiles, eq(driveFiles.id, chatVoiceNotes.fileId))
    .where(
      and(
        eq(chatVoiceNotes.orgId, orgId),
        eq(driveFiles.orgId, orgId),
        eq(driveFiles.status, "confirmed"),
        inArray(chatVoiceNotes.messageId, messageIds),
      ),
    );
  if (rows.length === 0) return empty;

  let storage: { bucket: string; client: S3Client };
  try {
    storage = requireVoiceStorage();
  } catch (error) {
    if (error instanceof VoiceConfigError) {
      console.warn(
        "[obrolan] R2 belum dikonfigurasi — pemutar suara disembunyikan.",
      );
      return empty;
    }
    throw error;
  }
  const out = new Map<string, VoiceAttachment>();
  // M16: Anchor SigV4 signingDate to a 5-minute floor bucket (15-min TTL =>
  // >= 10 min remaining) so 5s router.refresh() polls produce stable URLs and
  // do not interrupt or rewind active <audio> playback.
  const bucketMs = 300_000;
  const signingDate = new Date(Math.floor(Date.now() / bucketMs) * bucketMs);
  await Promise.all(
    rows.map(async (r) => {
      const url = await getSignedUrl(
        storage.client,
        new GetObjectCommand({
          Bucket: storage.bucket,
          Key: r.key,
          ResponseContentType: r.mimeType,
        }),
        { expiresIn: VOICE_GET_TTL_SECONDS, signingDate },
      );
      out.set(r.messageId, { url, durationSec: r.durationSec });
    }),
  );
  return out;
}
