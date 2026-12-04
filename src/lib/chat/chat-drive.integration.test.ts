import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { organizations, users } from "@/db/schema";

const itDb = process.env.RUN_DB_TESTS === "1" ? it : it.skip;

describe("chat + drive integration", () => {
  const suffix = Date.now().toString(36);
  let db!: Awaited<ReturnType<() => Promise<typeof import("@/db")>>>["db"];
  let chat!: typeof import("@/lib/chat/service");
  let drive!: typeof import("@/lib/drive/service");
  let InMemoryObjectStore!: typeof import("@/lib/drive/storage").InMemoryObjectStore;

  beforeAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    ({ db } = await import("@/db"));
    chat = await import("@/lib/chat/service");
    drive = await import("@/lib/drive/service");
    ({ InMemoryObjectStore } = await import("@/lib/drive/storage"));
  });

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  afterAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    for (const id of createdOrgIds) {
      await db.delete(organizations).where(eq(organizations.id, id));
    }
    for (const id of createdUserIds) {
      await db.delete(users).where(eq(users.id, id));
    }
  });

  async function makeUser(tag: string): Promise<string> {
    const user = await (
      await import("@/lib/repos/user-repo")
    ).createUser({
      workosUserId: `it-cd-${suffix}-${tag}`,
      email: `it-cd-${suffix}-${tag}@test.id`,
    });
    createdUserIds.push(user.id);
    return user.id;
  }

  async function makeOrgWithOwner(): Promise<{
    userId: string;
    orgId: string;
  }> {
    const owner = await makeUser(`org-${createdOrgIds.length}`);
    const org = await (
      await import("@/lib/repos/org-repo")
    ).createOrg(
      {
        name: `CD Org ${suffix}-${createdOrgIds.length}`,
        slug: `it-cd-${suffix}-${createdOrgIds.length}`,
      },
      owner,
    );
    createdOrgIds.push(org.id);
    return { userId: owner, orgId: org.id };
  }

  itDb(
    "direct conversation roundtrip: open, message, list, non-member rejection",
    async () => {
      const a = await makeOrgWithOwner();
      const b = await makeUser("b");
      const outsiderOrg = await makeOrgWithOwner();
      // b join org a sebagai member
      await db.execute(
        // raw insert via drizzle schema
        (await import("drizzle-orm"))
          .sql`insert into org_memberships (org_id, user_id, role)
        values (${a.orgId}, ${b}, 'member')`,
      );

      const first = await chat.openDirect(a.userId, a.orgId, b);
      expect(first.created).toBe(true);
      // Idempoten: pasangan sama -> percakapan sama
      const second = await chat.openDirect(b, a.orgId, a.userId);
      expect(second.created).toBe(false);
      expect(second.conversationId).toBe(first.conversationId);

      await chat.sendMessage(
        a.userId,
        a.orgId,
        first.conversationId,
        "Halo dunia",
      );
      const msgs = await chat.listMessages(b, a.orgId, first.conversationId);
      expect(msgs).toHaveLength(1);
      expect(msgs[0].body).toBe("Halo dunia");
      expect(msgs[0].userId).toBe(a.userId);

      // Non-member org lain ditolak
      await expect(
        chat.listMessages(
          outsiderOrg.userId,
          outsiderOrg.orgId,
          first.conversationId,
        ),
      ).rejects.toThrow();
      // Member org tapi bukan anggota percakapan (direct hanya a+b; buat user c)
      const c = await makeUser("c");
      await db.execute(
        (await import("drizzle-orm"))
          .sql`insert into org_memberships (org_id, user_id, role)
        values (${a.orgId}, ${c}, 'member')`,
      );
      await expect(
        chat.sendMessage(c, a.orgId, first.conversationId, "nyelundup"),
      ).rejects.toThrow(/bukan anggota/);
    },
  );

  itDb(
    "idempotency key: same-key retry dedupes, edited text or other sender rejected",
    async () => {
      const a = await makeOrgWithOwner();
      const b = await makeUser("idem-b");
      await db.execute(
        (await import("drizzle-orm"))
          .sql`insert into org_memberships (org_id, user_id, role)
        values (${a.orgId}, ${b}, 'member')`,
      );
      const { conversationId } = await chat.openDirect(a.userId, a.orgId, b);
      const key = `idem-${suffix}`;

      const first = await chat.sendMessage(
        a.userId,
        a.orgId,
        conversationId,
        "teks asli",
        { clientMsgId: key },
      );
      // Retry identik: pemenang yang sama, bukan baris baru.
      const retry = await chat.sendMessage(
        a.userId,
        a.orgId,
        conversationId,
        "teks asli",
        { clientMsgId: key },
      );
      expect(retry.id).toBe(first.id);
      // Kunci dipakai ulang dengan teks edit: ditolak (cubic pr10 r4).
      await expect(
        chat.sendMessage(a.userId, a.orgId, conversationId, "teks edit", {
          clientMsgId: key,
        }),
      ).rejects.toThrow(/gagal dikirim/);
      // Kunci milik pengirim lain: ditolak.
      await expect(
        chat.sendMessage(b, a.orgId, conversationId, "teks asli", {
          clientMsgId: key,
        }),
      ).rejects.toThrow(/gagal dikirim/);
      const msgs = await chat.listMessages(a.userId, a.orgId, conversationId);
      expect(msgs).toHaveLength(1);
    },
  );

  itDb(
    "group conversation: create, member list, empty name rejected",
    async () => {
      const { userId, orgId } = await makeOrgWithOwner();
      const m = await makeUser("gm");
      await db.execute(
        (await import("drizzle-orm"))
          .sql`insert into org_memberships (org_id, user_id, role)
        values (${orgId}, ${m}, 'member')`,
      );
      const g = await chat.createGroup(userId, orgId, {
        name: "Tim Proyek",
        memberUserIds: [m],
      });
      expect(g.kind).toBe("group");
      const members = await chat.listMembers(userId, orgId, g.id);
      expect(members.map((x) => x.userId).sort()).toEqual([userId, m].sort());
      await expect(
        chat.createGroup(userId, orgId, { name: "  ", memberUserIds: [] }),
      ).rejects.toThrow(/wajib diisi/);
      // Anggota lintas org ditolak
      const outsider = await makeOrgWithOwner();
      await expect(
        chat.createGroup(userId, orgId, {
          name: "X",
          memberUserIds: [outsider.userId],
        }),
      ).rejects.toThrow();
    },
  );

  itDb("drive: folder tree + isolation", async () => {
    const { userId, orgId } = await makeOrgWithOwner();
    const other = await makeOrgWithOwner();

    // presign butuh kredensial R2 -> ConfigError (setup), bukan crash.
    // Asersi HANYA di lingkungan tanpa R2 (cubic chat-drive.test:96):
    // dengan kredensial valid, presign sukses dan folder-isolation tetap
    // harus jalan, bukan gagal di assertion ini.
    const hasR2 = Boolean(
      process.env.R2_ACCOUNT_ID &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY &&
      process.env.R2_BUCKET,
    );
    if (!hasR2) {
      await expect(
        drive.presignUpload(userId, orgId, "a.txt", "text/plain", 10),
      ).rejects.toThrow(/Konfigurasi drive/);
    }

    const root = await drive.createFolder(userId, orgId, "Dokumen");
    const sub = await drive.createFolder(userId, orgId, "Kontrak", root.id);
    const tree = await drive.folderTree(userId, orgId);
    expect(tree.map((f) => f.id).sort()).toEqual([root.id, sub.id].sort());
    // Duplikat nama per induk ditolak
    await expect(drive.createFolder(userId, orgId, "Dokumen")).rejects.toThrow(
      /sudah dipakai/,
    );
    // Sub dengan nama sama di induk lain OK
    const otherRoot = await drive.createFolder(userId, orgId, "Lainnya");
    await drive.createFolder(userId, orgId, "Dokumen", otherRoot.id);

    const listing = await drive.listFolder(userId, orgId, null);
    expect(listing.folders.map((f) => f.name).sort()).toEqual(
      ["Dokumen", "Lainnya"].sort(),
    );

    // Org isolation: org lain tidak melihat folder org ini
    const otherListing = await drive.listFolder(
      other.userId,
      other.orgId,
      null,
    );
    expect(otherListing.folders).toHaveLength(0);
    // Org isolation: folder org lain tak terlihat
    await expect(
      drive.createFolder(other.userId, other.orgId, "X", root.id),
    ).rejects.toThrow(/tidak ditemukan/);
  });

  itDb(
    "drive quota reject: presigned rows consume quota even without R2 upload",
    async () => {
      const store = new InMemoryObjectStore();
      const { userId, orgId } = await makeOrgWithOwner();
      const full = await drive.presignUpload(
        userId,
        orgId,
        "a.bin",
        "application/octet-stream",
        drive.DRIVE_MAX_FILE_BYTES,
        null,
        store,
      );
      store.put(full.key, drive.DRIVE_MAX_FILE_BYTES);
      await drive.confirmUpload(userId, orgId, full.fileId, store);

      // Inject 9 GiB more to hit the 10 GiB org quota
      const { driveFiles } = await import("@/db/schema");
      await db.insert(driveFiles).values({
        orgId,
        folderId: null,
        key: `${orgId}/quota-test/rest.bin`,
        fileName: "rest.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 9 * 1024 * 1024 * 1024,
        uploadedBy: userId,
      });
      expect(await drive.driveUsageBytes(orgId)).toBe(drive.DRIVE_QUOTA_BYTES);

      await expect(
        drive.presignUpload(
          userId,
          orgId,
          "b.bin",
          "application/octet-stream",
          1,
          null,
          store,
        ),
      ).rejects.toThrow(/Kuota drive organisasi penuh/);
      expect(await drive.driveUsageBytes(orgId)).toBe(drive.DRIVE_QUOTA_BYTES);
    },
  );

  itDb(
    "drive full lifecycle with InMemoryObjectStore: presign, confirm, size mismatch, listFolderWithParent, presignDownloadUrl, purge, deleteFile",
    async () => {
      const store = new InMemoryObjectStore();
      const { userId, orgId } = await makeOrgWithOwner();
      const root = await drive.createFolder(userId, orgId, "Dokumen");
      const sub = await drive.createFolder(userId, orgId, "Sub", root.id);

      const presign = await drive.presignUpload(
        userId,
        orgId,
        "kontrak.pdf",
        "application/pdf",
        256,
        sub.id,
        store,
      );
      store.put(presign.key, 256, "application/pdf");
      const confirmed = await drive.confirmUpload(
        userId,
        orgId,
        presign.fileId,
        store,
      );
      expect(confirmed.status).toBe("confirmed");

      const listing = await drive.listFolderWithParent(userId, orgId, sub.id);
      expect(listing.parentFolderId).toBe(root.id);
      expect(listing.files.map((f) => f.id)).toEqual([confirmed.id]);

      const downloadUrl = await drive.presignDownloadUrl(
        userId,
        orgId,
        confirmed.key,
        confirmed.mimeType,
        300,
        store,
      );
      expect(downloadUrl).toContain(confirmed.key);

      // Size mismatch removes object + pending row
      const mismatch = await drive.presignUpload(
        userId,
        orgId,
        "bad.pdf",
        "application/pdf",
        100,
        sub.id,
        store,
      );
      store.put(mismatch.key, 999);
      await expect(
        drive.confirmUpload(userId, orgId, mismatch.fileId, store),
      ).rejects.toThrow(/Ukuran objek tidak sesuai/);
      expect(store.has(mismatch.key)).toBe(false);

      // Expired pending purge removes DB row + object
      const { driveFiles } = await import("@/db/schema");
      const expiredKey = `${orgId}/expired/old.bin`;
      store.put(expiredKey, 50);
      await db.insert(driveFiles).values({
        orgId,
        folderId: null,
        key: expiredKey,
        fileName: "old.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 50,
        uploadedBy: userId,
        status: "pending",
        expiresAt: new Date(Date.now() - 60_000),
      });
      await drive.purgeExpiredDrivePending(orgId, store);
      expect(store.has(expiredKey)).toBe(false);

      // Delete confirmed file removes DB row + object
      await drive.deleteFile(userId, orgId, confirmed.id, store);
      expect(store.has(confirmed.key)).toBe(false);
    },
  );

  itDb(
    "chat voice note lifecycle and batched listConversationsWithPeers with InMemoryObjectStore",
    async () => {
      const store = new InMemoryObjectStore();
      const a = await makeOrgWithOwner();
      const b = await makeUser("vb");
      await db.execute(
        (await import("drizzle-orm"))
          .sql`insert into org_memberships (org_id, user_id, role)
        values (${a.orgId}, ${b}, 'member')`,
      );
      const { conversationId } = await chat.openDirect(a.userId, a.orgId, b);

      const convs = await chat.listConversationsWithPeers(a.userId, a.orgId);
      expect(convs.find((c) => c.id === conversationId)?.peerUserIds).toEqual([
        b,
      ]);

      const presigned = await chat.presignVoiceNote(
        a.userId,
        a.orgId,
        { fileName: "v.webm", mimeType: "audio/webm", sizeBytes: 128 },
        store,
      );
      store.put(presigned.key, 128, "audio/webm");
      const msg = await chat.sendVoiceNote(
        a.userId,
        a.orgId,
        {
          conversationId,
          fileId: presigned.fileId,
          durationSec: 4,
          clientMsgId: `v-${suffix}`,
        },
        store,
      );
      const attachments = await chat.listVoiceAttachments(
        b,
        a.orgId,
        conversationId,
        [msg.id],
        store,
      );
      expect(attachments.get(msg.id)).toEqual({
        url: expect.stringContaining(presigned.key),
        durationSec: 4,
      });
    },
  );

  itDb(
    "drive org isolation: file milik org lain tidak terlihat/dihapus",
    async () => {
      const { userId, orgId } = await makeOrgWithOwner();
      const other = await makeOrgWithOwner();
      const { driveFiles } = await import("@/db/schema");
      const [file] = await db
        .insert(driveFiles)
        .values({
          orgId,
          folderId: null,
          key: `${orgId}/iso/test.txt`,
          fileName: "test.txt",
          mimeType: "text/plain",
          sizeBytes: 5,
          uploadedBy: userId,
        })
        .returning();
      // Org lain: deleteFile -> NotFound (guard org sebelum R2 config)
      await expect(
        drive.deleteFile(other.userId, other.orgId, file.id),
      ).rejects.toThrow(/tidak ditemukan/);
    },
  );

  itDb("sanitizeFileName: no .., no leading /, control chars", () => {
    expect(drive.sanitizeFileName("../../etc/passwd")).not.toContain("..");
    expect(drive.sanitizeFileName("../../etc/passwd")).not.toContain("/");
    expect(drive.sanitizeFileName("/abs/path.txt")).not.toMatch(/^\//);
    expect(drive.sanitizeFileName("normal-file_v2.txt")).toBe(
      "normal-file_v2.txt",
    );
    expect(() => drive.sanitizeFileName("...")).toThrow();
    expect(() => drive.sanitizeFileName("")).toThrow();
  });
});
