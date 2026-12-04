/**
 * Drive service: folder + file S3-compatible (Cloudflare R2 / ObjectStore).
 *
 * Kontrak hardening: orgId-first, requireOrgRole per mutasi, audit, safe-int
 * ukuran file, kuota per org (sum size_bytes, default 10GB). presignUpload
 * hanya membuat baris + URL PUT presigned — klien yang mengunggah langsung
 * ke object store. Hapus file: admin+ boleh menghapus file milik orang lain.
 * Kredensial R2 tidak tersedia lokal: DriveConfigError setup dengan pesan jelas.
 */
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { randomUUID } from "crypto";
import { db } from "@/db";
import {
  driveFiles,
  driveFolders,
  type DriveFile,
  type DriveFolder,
} from "@/db/schema";
import { NotFoundError, requireOrgRole, type DbExecutor } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  DriveConfigError,
  defaultObjectStore,
  type HeadObjectResult,
  type ObjectStore,
} from "./storage";

export {
  DriveConfigError,
  DriveConfigError as ConfigError,
  type ObjectStore,
} from "./storage";

export class DriveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DriveError";
  }
}

/** Kuota drive per org: 10 GB (sesuai spesifikasi). */
export const DRIVE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;

/** Batas ukuran per file: satu baris tidak boleh mengunci seluruh kuota. */
export const DRIVE_MAX_FILE_BYTES = 1 * 1024 * 1024 * 1024;

/** Tipe konten aktif yang tidak boleh disimpan apa adanya (stored XSS). */
const ACTIVE_CONTENT_MIME_RE =
  /^(text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml)\b/i;

const PRESIGN_TTL_SECONDS = 900;

async function requireFolder(
  orgId: string,
  folderId: string,
  notFoundMessage = "Folder tidak ditemukan.",
): Promise<{ id: string; parentId: string | null }> {
  const [folder] = await db
    .select({ id: driveFolders.id, parentId: driveFolders.parentId })
    .from(driveFolders)
    .where(and(eq(driveFolders.id, folderId), eq(driveFolders.orgId, orgId)))
    .limit(1);
  if (!folder) throw new NotFoundError(notFoundMessage);
  return folder;
}

async function sumOrgUsageBytes(
  orgId: string,
  exec: DbExecutor = db,
): Promise<number> {
  const [{ used }] = await exec
    .select({
      used: sql<number>`coalesce(sum(${driveFiles.sizeBytes}), 0)::bigint`,
    })
    .from(driveFiles)
    .where(eq(driveFiles.orgId, orgId));
  return Number(used);
}

/**
 * Sanitasi nama file untuk object key: tanpa '..', tanpa awalan '/',
 * tanpa kontrol karakter / pemisah path. Sisanya dipertahankan.
 */
export function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/]+/g, "-") // pemisah path apa pun -> '-'
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\.{2,}/g, ".") // '..' beruntun hilang -> tidak bisa naik direktori
    .replace(/^\.+/, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned.startsWith("..")) {
    throw new DriveError("Nama file tidak valid.");
  }
  return cleaned.slice(0, 200);
}

/**
 * Validasi + netralisasi MIME: format token/token, panjang wajar, dan tipe
 * konten aktif (html/svg/xml) dipaksa application/octet-stream supaya objek
 * R2 tidak pernah di-render sebagai halaman oleh browser.
 */
export function sanitizeMimeType(mimeType: string): string {
  const mime = mimeType.trim();
  if (!mime) throw new DriveError("Tipe file wajib diisi.");
  if (
    mime.length > 127 ||
    !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(mime)
  ) {
    throw new DriveError("Tipe file tidak valid.");
  }
  if (ACTIVE_CONTENT_MIME_RE.test(mime)) return "application/octet-stream";
  return mime;
}

export interface PresignResult {
  fileId: string;
  uploadUrl: string;
  key: string;
  /**
   * MIME yang ditandatangani pada URL (hasil sanitizeMimeType): klien
   * WAJIB memakainya sebagai header PUT — file.type asli bisa dinormalisasi
   * (html/svg -> octet-stream) dan mismatch menandatangani gagal (cubic
   * pr10 drive:221).
   */
  contentType: string;
  expiresInSeconds: number;
}

/**
 * Presigned PUT untuk unggah langsung klien -> ObjectStore. Key = <orgId>/<uuid>/<nama>.
 * Kuota diperiksa saat presign; baris dibuat "pending" (reservasi kuota)
 * dengan expiresAt — pending kadaluarsa dibersihkan (purgeExpiredPending)
 * saat presign berikutnya, jadi unggahan ditinggal tidak mengunci kuota
 * selamanya. confirmUpload verifikasi objek ada + ukurannya sama, lalu
 * flip ke confirmed.
 */
export async function presignUpload(
  userId: string,
  orgId: string,
  fileName: string,
  mimeType: string,
  sizeBytes: number,
  folderId?: string | null,
  store: ObjectStore = defaultObjectStore,
): Promise<PresignResult> {
  await requireOrgRole(userId, orgId, "member");
  store.assertConfigured?.();
  const safeName = sanitizeFileName(fileName);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new DriveError("Ukuran file harus bilangan bulat positif.");
  }
  if (sizeBytes > DRIVE_MAX_FILE_BYTES) {
    throw new DriveError("Ukuran file melebihi batas 1 GB per file.");
  }
  const safeMime = sanitizeMimeType(mimeType);

  if (folderId) {
    await requireFolder(orgId, folderId);
  }

  // Bersihkan reservasi kadaluarsa + objek yatimnya SEBELUM tx kuota
  // (penghapusan objek tak boleh di dalam tx DB).
  await purgeExpiredWithObjects(orgId, store);
  return db.transaction(async (tx) => {
    // Kunci per org: dua presign konkuren tidak boleh lolos kuota bersama.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`drive:${orgId}`}))`,
    );
    // Dedupe double-submit DULU, kuota kemudian (cubic pr10 drive:178):
    // klik kedua memakai ulang reservasi pending yang sama (tanpa alokasi
    // baru) — cek kuota dulu menolak retry sah saat nyaris penuh. Kunci:
    // nama+ukuran+MIME+folder+pengunggah (cubic pr10 drive:194: tanpa MIME,
    // file "a.png" JPEG menumpang URL bertanda PNG lalu PUT-nya gagal).
    const [existing] = await tx
      .select()
      .from(driveFiles)
      .where(
        and(
          eq(driveFiles.orgId, orgId),
          eq(driveFiles.uploadedBy, userId),
          eq(driveFiles.status, "pending"),
          eq(driveFiles.fileName, safeName),
          eq(driveFiles.mimeType, safeMime),
          eq(driveFiles.sizeBytes, sizeBytes),
          folderId
            ? eq(driveFiles.folderId, folderId)
            : isNull(driveFiles.folderId),
          gt(driveFiles.createdAt, new Date(Date.now() - 5 * 60 * 1000)),
        ),
      )
      .limit(1);
    if (existing) {
      const retryUrl = await store.presignPut({
        key: existing.key,
        contentType: existing.mimeType,
        contentLength: existing.sizeBytes,
        expiresInSeconds: PRESIGN_TTL_SECONDS,
      });
      return {
        fileId: existing.id,
        uploadUrl: retryUrl,
        key: existing.key,
        contentType: existing.mimeType,
        expiresInSeconds: PRESIGN_TTL_SECONDS,
      };
    }
    const used = await sumOrgUsageBytes(orgId, tx);
    if (used + sizeBytes > DRIVE_QUOTA_BYTES) {
      throw new DriveError(
        `Kuota drive organisasi penuh (${(used / 1e9).toFixed(2)} GB / 10 GB).`,
      );
    }
    const key = `${orgId}/${randomUUID()}/${safeName}`;
    const uploadUrl = await store.presignPut({
      key,
      contentType: safeMime,
      contentLength: sizeBytes,
      expiresInSeconds: PRESIGN_TTL_SECONDS,
    });
    const [file] = await tx
      .insert(driveFiles)
      .values({
        orgId,
        folderId: folderId ?? null,
        key,
        fileName: safeName,
        mimeType: safeMime,
        sizeBytes,
        uploadedBy: userId,
        status: "pending",
        // Kelonggaran 2x TTL presign: klien lambat tetap sempat confirm.
        expiresAt: new Date(Date.now() + PRESIGN_TTL_SECONDS * 2 * 1000),
      })
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "drive.file.presign",
        entity: "drive_file",
        entityId: file.id,
        metadata: { key, sizeBytes, folderId: folderId ?? null },
      },
      tx,
    );
    return {
      fileId: file.id,
      uploadUrl,
      key,
      contentType: safeMime,
      expiresInSeconds: PRESIGN_TTL_SECONDS,
    };
  });
}

/**
 * Presigned GET untuk membaca berkas org (mis. lampiran voice note chat).
 * Validasi keanggotaan org dan kepemilikan prefix orgId sebelum menandatangani.
 */
export async function presignDownloadUrl(
  userId: string,
  orgId: string,
  key: string,
  mimeType: string,
  ttlSec = PRESIGN_TTL_SECONDS,
  store: ObjectStore = defaultObjectStore,
): Promise<string> {
  await requireOrgRole(userId, orgId, "member");
  if (!key.startsWith(`${orgId}/`)) {
    throw new NotFoundError("File tidak ditemukan.");
  }
  const safeMime = sanitizeMimeType(mimeType);
  const expiresInSeconds = Number.isFinite(ttlSec)
    ? Math.min(Math.max(Math.round(ttlSec), 1), 3600)
    : PRESIGN_TTL_SECONDS;
  return store.presignGet({
    key,
    responseContentType: safeMime,
    expiresInSeconds,
  });
}

/**
 * Hapus reservasi pending yang kadaluarsa (dipanggil dalam transaksi).
 * Kembalikan object key yang BENAR-BENAR dihapus agar pemanggil menghapus
 * objeknya setelah commit (cubic pr10 drive:562, r2:296): DELETE
 * mengulang predikat pending+kadaluarsa — reservasi yang terkonfirmasi
 * di antara SELECT dan DELETE tidak boleh ikut terhapus, dan key-nya
 * tidak boleh masuk daftar hapus objek (itu data user!).
 */
async function purgeExpiredPending(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  orgId: string,
): Promise<string[]> {
  const expired = await tx
    .select({ id: driveFiles.id, key: driveFiles.key })
    .from(driveFiles)
    .where(
      and(
        eq(driveFiles.orgId, orgId),
        eq(driveFiles.status, "pending"),
        sql`${driveFiles.expiresAt} is not null and ${driveFiles.expiresAt} < now()`,
      ),
    );
  if (expired.length === 0) return [];
  const deleted = await tx
    .delete(driveFiles)
    .where(
      and(
        inArray(
          driveFiles.id,
          expired.map((r) => r.id),
        ),
        eq(driveFiles.orgId, orgId),
        eq(driveFiles.status, "pending"),
        sql`${driveFiles.expiresAt} is not null and ${driveFiles.expiresAt} < now()`,
      ),
    )
    .returning();
  return deleted.map((r) => r.key);
}

/**
 * Purge reservasi kadaluarsa + objek yatimnya (best-effort, di luar
 * tx DB): tanpa ini unggahan terbengkalai menumpuk di luar kuota.
 */
async function purgeExpiredWithObjects(
  orgId: string,
  store: ObjectStore = defaultObjectStore,
): Promise<void> {
  const keys = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`drive:${orgId}`}))`,
    );
    return purgeExpiredPending(tx, orgId);
  });
  if (keys.length === 0) return;
  try {
    store.assertConfigured?.();
    await Promise.all(
      keys.map((key) => store.deleteObject(key).catch(() => {})),
    );
  } catch (error) {
    if (error instanceof DriveConfigError) return;
    // R2 belum dikonfigurasi / jaringan down: baris sudah dibebaskan,
    // objek yatim menunggu purge berikut.
  }
}

/** Pembersih reservasi kadaluarsa di luar presign (untuk sweeper terjadwal). */
export async function purgeExpiredDrivePending(
  orgId: string,
  store: ObjectStore = defaultObjectStore,
): Promise<void> {
  await purgeExpiredWithObjects(orgId, store);
}

async function rejectInvalidUpload(
  orgId: string,
  file: DriveFile,
  store: ObjectStore,
): Promise<never> {
  await store.deleteObject(file.key).catch(() => {});
  await db
    .delete(driveFiles)
    .where(and(eq(driveFiles.id, file.id), eq(driveFiles.orgId, orgId)));
  throw new DriveError(
    "Ukuran objek tidak sesuai reservasi. Silakan unggah ulang.",
  );
}

export async function confirmUpload(
  userId: string,
  orgId: string,
  fileId: string,
  store: ObjectStore = defaultObjectStore,
): Promise<DriveFile> {
  await requireOrgRole(userId, orgId, "member");
  store.assertConfigured?.();
  const [file] = await db
    .select()
    .from(driveFiles)
    .where(and(eq(driveFiles.id, fileId), eq(driveFiles.orgId, orgId)))
    .limit(1);
  if (!file) throw new NotFoundError("File tidak ditemukan.");
  if (file.status === "confirmed") return file; // idempoten
  // Verifikasi objek ada DAN ukurannya sama dengan reservasi — kalau beda,
  // kuota enforcement dan tampilan akan berlainan.
  const head = await store.headObject(file.key);
  if (!head || (head.contentLength ?? -1) !== file.sizeBytes) {
    return rejectInvalidUpload(orgId, file, store);
  }
  const [updated] = await db
    .update(driveFiles)
    .set({ status: "confirmed", confirmedAt: new Date(), expiresAt: null })
    .where(and(eq(driveFiles.id, file.id), eq(driveFiles.orgId, orgId)))
    .returning();
  if (!updated) throw new NotFoundError("File tidak ditemukan.");
  // Re-validasi pasca-flip (TOCTOU HEAD): presigned PUT masih berlaku 900 dtk
  // sehingga bytes bisa diganti setelah HEAD pertama. HEAD kedua mempersempit
  // jendela balap ke milidetik; ketidakcocokan pasti membatalkan konfirmasi.
  // (Perbaikan penuh butuh object versioning di bucket — infra, di luar kode.)
  // Fail closed (cubic pr10 drive:333): HEAD di-retry 3x; ketidakcocokan
  // PASTI maupun HEAD yang tetap gagal membatalkan konfirmasi (buang
  // objek + reservasi, klien unggah ulang). Konfirmasi tanpa verifikasi
  // membiarkan overwrite pasca-HEAD lolos.
  let recheck: HeadObjectResult | null = null;
  let gotDefinitive = false;
  let recheckError: unknown = null;
  for (let attempt = 0; attempt < 3 && !gotDefinitive; attempt++) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- loop retry: percobaan berikutnya hanya kalau percobaan ini gagal
      recheck = await store.headObject(file.key);
      gotDefinitive = true;
    } catch (e) {
      recheckError = e; // retry: HEAD non-definitif (jaringan)
    }
  }
  if (!gotDefinitive) {
    console.error("[drive] recheck HEAD gagal, konfirmasi dibatalkan:", {
      key: file.key,
      error: recheckError,
    });
  }
  if (!recheck || (recheck.contentLength ?? -1) !== file.sizeBytes) {
    return rejectInvalidUpload(orgId, file, store);
  }
  return updated;
}

export async function createFolder(
  userId: string,
  orgId: string,
  name: string,
  parentId?: string | null,
): Promise<DriveFolder> {
  await requireOrgRole(userId, orgId, "member");
  const safeName = sanitizeFileName(name);
  if (parentId) {
    await requireFolder(orgId, parentId, "Folder induk tidak ditemukan.");
  }
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`drive-folder:${orgId}`}))`,
    );
    // Nama unik per induk (root = parent NULL) — dedupe app-side.
    const [dup] = await tx
      .select({ id: driveFolders.id })
      .from(driveFolders)
      .where(
        and(
          eq(driveFolders.orgId, orgId),
          parentId
            ? eq(driveFolders.parentId, parentId)
            : isNull(driveFolders.parentId),
          eq(driveFolders.name, safeName),
        ),
      )
      .limit(1);
    if (dup) throw new DriveError("Nama folder sudah dipakai di lokasi ini.");
    const [folder] = await tx
      .insert(driveFolders)
      .values({
        orgId,
        parentId: parentId ?? null,
        name: safeName,
        createdBy: userId,
      })
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "drive.folder.create",
        entity: "drive_folder",
        entityId: folder.id,
        metadata: { name: safeName, parentId: parentId ?? null },
      },
      tx,
    );
    return folder;
  });
}

export interface FolderEntry {
  folders: DriveFolder[];
  files: DriveFile[];
  /** True bila daftar dipotong batas baca (probe limit+1, bukan heuristik). */
  truncated: boolean;
}

export interface FolderWithParentEntry extends FolderEntry {
  parentFolderId: string | null;
}

export async function listFolderWithParent(
  userId: string,
  orgId: string,
  folderId?: string | null,
  limit = 200,
): Promise<FolderWithParentEntry> {
  await requireOrgRole(userId, orgId, "member");
  const parentFolderId = folderId
    ? (await requireFolder(orgId, folderId)).parentId
    : null;
  const capped = Math.min(Math.max(limit, 1), 1000);
  // Probe +1 baris per sisi (cubic pr10 r3:9193): length === batas BUKAN
  // bukti pemotongan (tepat 200 = lengkap) — kelebihan probe yang bicara.
  const [foldersProbe, filesProbe] = await Promise.all([
    db
      .select()
      .from(driveFolders)
      .where(
        and(
          eq(driveFolders.orgId, orgId),
          folderId
            ? eq(driveFolders.parentId, folderId)
            : isNull(driveFolders.parentId),
        ),
      )
      .orderBy(asc(driveFolders.name))
      .limit(capped + 1),
    db
      .select()
      .from(driveFiles)
      .where(
        and(
          eq(driveFiles.orgId, orgId),
          // Reservasi pending (belum terkonfirmasi) tidak ditampilkan.
          eq(driveFiles.status, "confirmed"),
          folderId
            ? eq(driveFiles.folderId, folderId)
            : isNull(driveFiles.folderId),
        ),
      )
      .orderBy(asc(driveFiles.fileName))
      .limit(capped + 1),
  ]);
  return {
    folders: foldersProbe.slice(0, capped),
    files: filesProbe.slice(0, capped),
    truncated: foldersProbe.length > capped || filesProbe.length > capped,
    parentFolderId,
  };
}

export async function listFolder(
  userId: string,
  orgId: string,
  folderId?: string | null,
  limit = 200,
): Promise<FolderEntry> {
  const { folders, files, truncated } = await listFolderWithParent(
    userId,
    orgId,
    folderId,
    limit,
  );
  return { folders, files, truncated };
}

/** Pohon folder org (breadcrumb / navigasi). */
export async function folderTree(
  userId: string,
  orgId: string,
  limit = 1000,
): Promise<DriveFolder[]> {
  await requireOrgRole(userId, orgId, "member");
  return db
    .select()
    .from(driveFolders)
    .where(eq(driveFolders.orgId, orgId))
    .orderBy(asc(driveFolders.name))
    .limit(Math.min(Math.max(limit, 1), 5000));
}

export async function deleteFile(
  userId: string,
  orgId: string,
  fileId: string,
  store: ObjectStore = defaultObjectStore,
): Promise<void> {
  await requireOrgRole(userId, orgId, "member");
  const [file] = await db
    .select()
    .from(driveFiles)
    .where(and(eq(driveFiles.id, fileId), eq(driveFiles.orgId, orgId)))
    .limit(1);
  if (!file) throw new NotFoundError("File tidak ditemukan.");
  if (file.uploadedBy !== userId) {
    // Non-pemilik: wajib admin+ (pola konsisten: member hanya file sendiri).
    await requireOrgRole(userId, orgId, "admin");
  }
  store.assertConfigured?.();
  await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(driveFiles)
      .where(and(eq(driveFiles.id, fileId), eq(driveFiles.orgId, orgId)))
      .returning();
    if (deleted.length === 0) {
      throw new NotFoundError("File tidak ditemukan.");
    }
    void deleted;
    await recordAudit(
      {
        orgId,
        userId,
        action: "drive.file.delete",
        entity: "drive_file",
        entityId: fileId,
        metadata: { key: file.key, ownerUserId: file.uploadedBy },
      },
      tx,
    );
  });
  // Hapus objek R2 SETELAH baris ter-commit. Gagal R2 tidak dibiarkan jadi
  // orphan sunyi: catat audit "delete.object.failed" berisi key supaya bisa
  // dibersihkan/diulang; user tetap melihat file terhapus (metadata hilang).
  try {
    await store.deleteObject(file.key);
  } catch (error) {
    // Audit member-readable hanya menyimpan NAMA error; pesan mentah SDK
    // (bisa memuat detail backend) hanya ke log server.
    console.error("[drive] hapus objek R2 gagal:", { key: file.key, error });
    await recordAudit({
      orgId,
      userId,
      action: "drive.file.delete.object_failed",
      entity: "drive_file",
      entityId: fileId,
      metadata: {
        key: file.key,
        error: error instanceof Error ? error.name || "R2Error" : "UnknownError",
      },
    });
    throw error;
  }
}

export async function driveUsageBytes(orgId: string): Promise<number> {
  // Semua baris dihitung — termasuk pending kadaluarsa yang belum di-purge
  // (cubic pr10 drive:562): objek R2-nya masih ada sampai purge
  // menghapusnya, jadi menguranginya dari kuota menyembunyikan pemakaian.
  return sumOrgUsageBytes(orgId);
}
