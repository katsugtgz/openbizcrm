/**
 * Team chat service: percakapan (group/direct), pesan, & voice note (SPEC #62).
 *
 * Kontrak hardening: repos orgId-first, requireOrgRole di setiap operasi,
 * audit via recordAudit (tx-aware), sesi WorkOS diselesaikan di actions.
 * Akses percakapan = keanggotaan chatConversationMembers (bukan sekadar
 * keanggotaan org). Percakapan direct: pasangan anggota dedupe — percakapan
 * 1:1 yang sama tidak dibuat dua kali.
 */
import { and, asc, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  chatConversationMembers,
  chatConversations,
  chatMessages,
  chatVoiceNotes,
  driveFiles,
  orgMemberships,
  type ChatConversation,
  type ChatMessage,
  type DriveFile,
} from "@/db/schema";
import {
  NotFoundError,
  assertInternalId,
  requireOrgRole,
  requireRole,
} from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  DriveConfigError,
  DriveError,
  confirmUpload,
  presignDownloadUrl,
  presignUpload,
  type ObjectStore,
  type PresignResult,
} from "@/lib/drive/service";
import { publishChatMessage } from "./realtime";
import {
  clampVoiceDuration,
  voiceBodyText,
} from "./voice-format";
import {
  VoiceValidationError,
  assertVoiceMime,
  assertVoiceSize,
} from "./voice-validation";

export { VoiceValidationError } from "./voice-validation";

export class ChatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatError";
  }
}

/** Sinyal ke klien bahwa reservasi unggahan hilang/kadaluarsa — presign + unggah ulang. */
export class VoiceReuploadError extends ChatError {
  constructor(message: string) {
    super(message);
    this.name = "VoiceReuploadError";
  }
}

/** Batas isi pesan: tanpa ini body multi-MB ikut tersimpan + terpublish. */
export const MAX_CHAT_MESSAGE_LENGTH = 8000;

/** Anggota maksimum per grup (batasi kueri guard + ukuran insert). */
export const MAX_GROUP_MEMBERS = 1000;

/**
 * Jendela dedupe double-submit grup: nama+pembuat+anggota identik dalam
 * jendela ini dianggap satu (best-effort app-side). Pesan memakai kunci
 * idempotensi klien (client_msg_id), bukan jendela waktu.
 */
const CREATE_GROUP_DEDUPE_WINDOW_MS = 30_000;

const VOICE_GET_TTL_SECONDS = 900;

type ChatTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Percakapan wajib ada di org pemanggil; org guard tetap requireOrgRole di luar ini. */
async function requireConversation(
  orgId: string,
  conversationId: string,
): Promise<ChatConversation> {
  const [conv] = await db
    .select()
    .from(chatConversations)
    .where(
      and(
        eq(chatConversations.id, conversationId),
        eq(chatConversations.orgId, orgId),
      ),
    )
    .limit(1);
  if (!conv) throw new NotFoundError("Percakapan tidak ditemukan.");
  return conv;
}

/** Non-member ditolak eksplisit (bukan NotFound — caller sudah lolos org guard). */
async function requireMember(
  conversationId: string,
  userId: string,
): Promise<void> {
  const [m] = await db
    .select({ id: chatConversationMembers.id })
    .from(chatConversationMembers)
    .where(
      and(
        eq(chatConversationMembers.conversationId, conversationId),
        eq(chatConversationMembers.userId, userId),
      ),
    )
    .limit(1);
  if (!m) throw new ChatError("Anda bukan anggota percakapan ini.");
}

async function insertMessageTx(
  tx: ChatTx,
  input: {
    orgId: string;
    userId: string;
    conversationId: string;
    body: string;
    clientMsgId: string | null;
  },
): Promise<{ msg: ChatMessage; inserted: boolean }> {
  const { orgId, userId, conversationId, body, clientMsgId } = input;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`chat-msg:${conversationId}`}))`,
  );
  // Dedupe kunci klien, BUKAN konten+waktu (cubic pr10 chat:339):
  // "ok","ok" legit dalam 10 detik tidak boleh ditelan. Kunci duplikat
  // mengembalikan baris pemenang tanpa publish ulang (cubic pr10 :222).
  if (clientMsgId) {
    const [row] = await tx
      .insert(chatMessages)
      .values({ conversationId, orgId, userId, body, clientMsgId })
      .onConflictDoNothing({
        target: [chatMessages.conversationId, chatMessages.clientMsgId],
      })
      .returning();
    if (!row) {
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
      if (!winner) throw new ChatError("Pesan gagal dikirim, coba lagi.");
      // Pemenang konflik harus milik pengirim yang sama dengan isi sama
      // (cubic pr10 r4): retry yang memakai ulang kunci dengan teks edit
      // tidak boleh melapor sukses selagi teks baru dibuang. Pesan
      // generik — jangan bocorkan isi/pengirim baris pemenang.
      if (winner.userId !== userId || winner.body !== body) {
        throw new ChatError("Pesan gagal dikirim, coba lagi.");
      }
      return { msg: winner, inserted: false };
    }
    return { msg: row, inserted: true };
  }
  const [row] = await tx
    .insert(chatMessages)
    .values({ conversationId, orgId, userId, body })
    .returning();
  return { msg: row, inserted: true };
}

export interface DirectPair {
  conversationId: string;
  created: boolean;
}

/**
 * Percakapan direct 1:1: idempoten per pasangan user. Cari percakapan
 * direct yang berisi TEPAT kedua user; buat baru hanya jika belum ada.
 */
export async function openDirect(
  userId: string,
  orgId: string,
  otherUserId: string,
): Promise<DirectPair> {
  if (userId === otherUserId) {
    throw new ChatError(
      "Percakapan direct dengan diri sendiri tidak didukung.",
    );
  }
  await requireOrgRole(userId, orgId, "member");
  await requireOrgRole(otherUserId, orgId, "member");

  // Serialize + recheck di dalam satu tx (P2 cubic pr9 :115): dua openDirect
  // konkuren untuk pasangan sama tidak bisa buat duplikat — lookup kedua
  // dilakukan setelah advisory lock per-org.
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`chat:${orgId}`}))`,
    );
    // Percakapan direct org ini yang memuat kedua user sebagai anggota,
    // dan total anggotanya tepat 2.
    const [existing] = await tx
      .select({ c: chatConversations })
      .from(chatConversations)
      .innerJoin(
        chatConversationMembers,
        eq(chatConversationMembers.conversationId, chatConversations.id),
      )
      .where(
        and(
          eq(chatConversations.orgId, orgId),
          eq(chatConversations.kind, "direct"),
          inArray(chatConversationMembers.userId, [userId, otherUserId]),
        ),
      )
      .groupBy(chatConversations.id)
      .having(
        sql`count(distinct ${chatConversationMembers.userId}) = 2
            and count(*) = 2`,
      )
      .limit(1);
    if (existing) {
      return { conversationId: existing.c.id, created: false };
    }

    const [conv] = await tx
      .insert(chatConversations)
      .values({ orgId, kind: "direct", createdBy: userId })
      .returning();
    await tx.insert(chatConversationMembers).values([
      { conversationId: conv.id, orgId, userId },
      { conversationId: conv.id, orgId, userId: otherUserId },
    ]);
    await recordAudit(
      {
        orgId,
        userId,
        action: "chat.direct.open",
        entity: "chat_conversation",
        entityId: conv.id,
        metadata: { otherUserId },
      },
      tx,
    );
    return { conversationId: conv.id, created: true };
  });
}

export interface CreateGroupInput {
  name: string;
  memberUserIds: string[];
}

export async function createGroup(
  userId: string,
  orgId: string,
  input: CreateGroupInput,
): Promise<ChatConversation> {
  if (!input.name.trim()) throw new ChatError("Nama percakapan wajib diisi.");
  const memberIds = [...new Set(input.memberUserIds)].filter(
    (id) => id !== userId,
  );
  if (memberIds.length > MAX_GROUP_MEMBERS) {
    throw new ChatError(`Anggota grup melebihi batas (${MAX_GROUP_MEMBERS}).`);
  }
  await requireOrgRole(userId, orgId, "member");
  // Guard batch satu kueri (bukan N kueri sekuensial): ambil semua
  // membership sekaligus, lalu requireRole per id — kode error sama persis.
  if (memberIds.length > 0) {
    for (const id of memberIds) assertInternalId("userId", id);
    const rows = await db
      .select({ userId: orgMemberships.userId, role: orgMemberships.role })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          inArray(orgMemberships.userId, memberIds),
        ),
      );
    const byId = new Map(rows.map((r) => [r.userId, r]));
    for (const id of memberIds) requireRole(byId.get(id) ?? null, "member");
  }
  const name = input.name.trim();
  const conv = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`chat-group:${orgId}`}))`,
    );
    // Dedupe double-submit: grup identik (pembuat+nama+anggota) dalam
    // jendela singkat dianggap satu — tanpa idempotency key di skema.
    // SEMUA kandidat dicek (cubic pr10 r2:2191): limit(1) bisa mengambil
    // grup bernama sama yang SALAH anggotanya lalu membuat duplikat.
    const dups = await tx
      .select()
      .from(chatConversations)
      .where(
        and(
          eq(chatConversations.orgId, orgId),
          eq(chatConversations.kind, "group"),
          eq(chatConversations.createdBy, userId),
          eq(chatConversations.name, name),
          gt(
            chatConversations.createdAt,
            new Date(Date.now() - CREATE_GROUP_DEDUPE_WINDOW_MS),
          ),
        ),
      )
      .limit(10);
    if (dups.length > 0) {
      // Nama + pembuat saja tidak cukup (cubic pr10 chat:214): grup baru
      // bernama sama dengan anggota beda wajib jadi conversation baru.
      // Samakan himpunan anggota persis sebelum memakai ulang.
      const want = new Set([userId, ...memberIds]);
      for (const dup of dups) {
        const dupMembers = await tx
          .select({ userId: chatConversationMembers.userId })
          .from(chatConversationMembers)
          .where(eq(chatConversationMembers.conversationId, dup.id));
        const got = new Set(dupMembers.map((m) => m.userId));
        if (
          want.size === got.size &&
          [...want].every((id) => got.has(id))
        ) {
          return dup;
        }
      }
    }
    const [row] = await tx
      .insert(chatConversations)
      .values({
        orgId,
        kind: "group",
        name,
        createdBy: userId,
      })
      .returning();
    await tx
      .insert(chatConversationMembers)
      .values([
        { conversationId: row.id, orgId, userId },
        ...memberIds.map((uid) => ({
          conversationId: row.id,
          orgId,
          userId: uid,
        })),
      ]);
    await recordAudit(
      {
        orgId,
        userId,
        action: "chat.group.create",
        entity: "chat_conversation",
        entityId: row.id,
        metadata: { name: input.name, members: [userId, ...memberIds].length },
      },
      tx,
    );
    return row;
  });
  return conv;
}

export async function listConversations(
  userId: string,
  orgId: string,
): Promise<(ChatConversation & { memberCount: number })[]> {
  await requireOrgRole(userId, orgId, "member");
  const rows = await db
    .select({
      c: chatConversations,
      memberCount: sql<number>`count(${chatConversationMembers.id})::int`,
    })
    .from(chatConversations)
    .innerJoin(
      chatConversationMembers,
      eq(chatConversationMembers.conversationId, chatConversations.id),
    )
    .where(
      and(
        eq(chatConversations.orgId, orgId),
        sql`exists (select 1 from ${chatConversationMembers} m2
            where m2.conversation_id = ${chatConversations.id}
            and m2.user_id = ${userId})`,
      ),
    )
    .groupBy(chatConversations.id)
    .orderBy(desc(chatConversations.createdAt));
  return rows.map((r) => ({ ...r.c, memberCount: r.memberCount }));
}

export type ConversationWithPeers = ChatConversation & {
  memberCount: number;
  peerUserIds: string[];
};

/**
 * Daftar percakapan user beserta ID lawan bicara untuk percakapan direct
 * dalam SATU kueri batch (menghindari N+1 di render halaman obrolan).
 */
export async function listConversationsWithPeers(
  userId: string,
  orgId: string,
): Promise<ConversationWithPeers[]> {
  const conversations = await listConversations(userId, orgId);
  const directIds = conversations
    .filter((c) => c.kind === "direct")
    .map((c) => c.id);
  const peersByConv = new Map<string, string[]>();
  if (directIds.length > 0) {
    const rows = await db
      .select({
        conversationId: chatConversationMembers.conversationId,
        userId: chatConversationMembers.userId,
      })
      .from(chatConversationMembers)
      .where(
        and(
          eq(chatConversationMembers.orgId, orgId),
          inArray(chatConversationMembers.conversationId, directIds),
          ne(chatConversationMembers.userId, userId),
        ),
      )
      .orderBy(asc(chatConversationMembers.joinedAt));
    for (const r of rows) {
      const list = peersByConv.get(r.conversationId) ?? [];
      list.push(r.userId);
      peersByConv.set(r.conversationId, list);
    }
  }
  return conversations.map((c) => ({
    ...c,
    peerUserIds: c.kind === "direct" ? (peersByConv.get(c.id) ?? []) : [],
  }));
}

export async function sendMessage(
  userId: string,
  orgId: string,
  conversationId: string,
  body: string,
  opts: { clientMsgId?: string } = {},
): Promise<ChatMessage> {
  const text = body.trim();
  if (!text) throw new ChatError("Pesan tidak boleh kosong.");
  if (text.length > MAX_CHAT_MESSAGE_LENGTH) {
    throw new ChatError(
      `Pesan melebihi batas ${MAX_CHAT_MESSAGE_LENGTH} karakter.`,
    );
  }
  // Kunci idempotensi klien: string pendek opaques (UUID disarankan).
  const clientMsgId = opts.clientMsgId?.trim() || null;
  if (clientMsgId && clientMsgId.length > 64) {
    throw new ChatError("Kunci idempotensi tidak valid.");
  }
  await requireOrgRole(userId, orgId, "member");
  await requireConversation(orgId, conversationId);
  await requireMember(conversationId, userId);

  const { msg, inserted } = await db.transaction(async (tx) => {
    const res = await insertMessageTx(tx, {
      orgId,
      userId,
      conversationId,
      body: text,
      clientMsgId,
    });
    if (res.inserted) {
      await recordAudit(
        {
          orgId,
          userId,
          action: "chat.message.send",
          entity: "chat_message",
          entityId: res.msg.id,
          metadata: { conversationId },
        },
        tx,
      );
    }
    return res;
  });
  if (inserted) {
    // Fire-and-forget: realtime gagal tidak boleh gagalkan pesan.
    void publishChatMessage({
      conversationId,
      orgId,
      messageId: msg.id,
      userId,
      body: msg.body,
      createdAt: msg.createdAt.toISOString(),
    });
  }
  return msg;
}

export interface PresignVoiceNoteInput {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

/**
 * Presign unggah voice note (SPEC #62): validasi audio dulu, lalu reservasi
 * baris drive_files (kuota ikut dihitung drive).
 */
export async function presignVoiceNote(
  userId: string,
  orgId: string,
  input: PresignVoiceNoteInput,
  store?: ObjectStore,
): Promise<PresignResult> {
  const safeMime = assertVoiceMime(input.mimeType);
  assertVoiceSize(input.sizeBytes);
  return presignUpload(
    userId,
    orgId,
    input.fileName,
    safeMime,
    input.sizeBytes,
    null,
    store,
  );
}

export interface SendVoiceNoteInput {
  conversationId: string;
  fileId: string;
  durationSec: number;
  clientMsgId: string;
}

/**
 * Kirim voice note: konfirmasi objek lewat drive service, lalu sisip pesan +
 * baris chat_voice_notes dalam SATU tx. Menegakkan requireConversation dan
 * requireMember sekaligus.
 */
export async function sendVoiceNote(
  userId: string,
  orgId: string,
  input: SendVoiceNoteInput,
  store?: ObjectStore,
): Promise<ChatMessage> {
  const conversationId = input.conversationId.trim();
  const fileId = input.fileId.trim();
  const clientMsgId = input.clientMsgId.trim();
  const durationSec = clampVoiceDuration(input.durationSec);

  if (!conversationId) throw new VoiceValidationError("Percakapan tak valid.");
  if (!fileId) throw new VoiceValidationError("Berkas audio tak valid.");
  if (!clientMsgId || clientMsgId.length > 64) {
    throw new VoiceValidationError("Kunci idempotensi tidak valid.");
  }

  await requireOrgRole(userId, orgId, "member");
  await requireConversation(orgId, conversationId);
  await requireMember(conversationId, userId);

  // Verifikasi objek + flip confirmed (gagal reservasi = VoiceReuploadError).
  let file: DriveFile;
  try {
    file = await confirmUpload(userId, orgId, fileId, store);
  } catch (error) {
    // The reservation is gone (cleaned up because it expired, or because
    // the object size differs): signal the client to presign + upload again
    // on the next Kirim. DriveConfigError propagates as setup error.
    if (error instanceof NotFoundError || error instanceof DriveError) {
      throw new VoiceReuploadError(error.message);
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
    const res = await insertMessageTx(tx, {
      orgId,
      userId,
      conversationId,
      body,
      clientMsgId,
    });
    // Tempel voice (no-op bila retry penuh; mismatch bila audio diganti
    // sambil memakai ulang kunci — kelas error sama dgn teks-edit).
    const [voice] = await tx
      .insert(chatVoiceNotes)
      .values({
        orgId,
        messageId: res.msg.id,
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
        .where(eq(chatVoiceNotes.messageId, res.msg.id))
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
          entityId: res.msg.id,
          metadata: { conversationId, voice: true },
        },
        tx,
      );
    }
    return res;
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
  return msg;
}

export interface VoiceAttachment {
  url: string;
  durationSec: number;
}

/**
 * Lampiran suara untuk pesan-pesan percakapan. Hanya file confirmed milik
 * org & percakapan yang sama; tanpa R2 = peta kosong (bukan 500 — body teks tetap ada).
 */
export async function listVoiceAttachments(
  userId: string,
  orgId: string,
  conversationId: string,
  messageIds: string[],
  store?: ObjectStore,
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
    .innerJoin(chatMessages, eq(chatMessages.id, chatVoiceNotes.messageId))
    .innerJoin(driveFiles, eq(driveFiles.id, chatVoiceNotes.fileId))
    .where(
      and(
        eq(chatVoiceNotes.orgId, orgId),
        eq(chatMessages.conversationId, conversationId),
        eq(driveFiles.orgId, orgId),
        eq(driveFiles.status, "confirmed"),
        inArray(chatVoiceNotes.messageId, messageIds),
      ),
    );
  if (rows.length === 0) return empty;

  try {
    const out = new Map<string, VoiceAttachment>();
    await Promise.all(
      rows.map(async (r) => {
        const url = await presignDownloadUrl(
          userId,
          orgId,
          r.key,
          r.mimeType,
          VOICE_GET_TTL_SECONDS,
          store,
        );
        out.set(r.messageId, { url, durationSec: r.durationSec });
      }),
    );
    return out;
  } catch (error) {
    if (error instanceof DriveConfigError) {
      console.warn(
        "[obrolan] R2 belum dikonfigurasi — pemutar suara disembunyikan.",
      );
      return empty;
    }
    throw error;
  }
}

export async function listMessages(
  userId: string,
  orgId: string,
  conversationId: string,
  limit = 50,
): Promise<ChatMessage[]> {
  await requireOrgRole(userId, orgId, "member");
  await requireConversation(orgId, conversationId);
  await requireMember(conversationId, userId);
  // Window TERBARU (P2 cubic pr9 :270): ambil pesan terbaru dulu (desc),
  // lalu dibalik jadi urutan kronologis. Tanpa ini percakapan >50 pesan
  // selalu menampilkan 50 pesan tertua dan pesan baru tak terlihat.
  const capped = Math.min(Math.max(limit, 1), 200);
  const rows = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.conversationId, conversationId))
    .orderBy(desc(chatMessages.createdAt))
    .limit(capped);
  return rows.reverse();
}

/** Anggota percakapan (untuk UI daftar peserta). */
export async function listMembers(
  userId: string,
  orgId: string,
  conversationId: string,
): Promise<{ userId: string }[]> {
  await requireOrgRole(userId, orgId, "member");
  await requireConversation(orgId, conversationId);
  await requireMember(conversationId, userId);
  return db
    .select({ userId: chatConversationMembers.userId })
    .from(chatConversationMembers)
    .where(eq(chatConversationMembers.conversationId, conversationId))
    .orderBy(asc(chatConversationMembers.joinedAt));
}
