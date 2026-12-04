"use server";

import {
  runAction,
  type ActionResult as BaseActionResult,
} from "@/lib/action-gate";
import {
  confirmUpload,
  createFolder,
  deleteFile,
  presignUpload,
} from "@/lib/drive/service";

export type ActionResult = BaseActionResult & {
  /** Presigned PUT URL + fileId + MIME bertanda saat presign berhasil. */
  uploadUrl?: string;
  fileId?: string;
  contentType?: string;
};

export async function presignUploadAction(
  formData: FormData,
): Promise<ActionResult> {
  const fileName = String(formData.get("fileName") ?? "");
  const mimeType = String(
    formData.get("mimeType") ?? "application/octet-stream",
  );
  const sizeBytes = Number(formData.get("sizeBytes") ?? "0");
  const folderIdRaw = String(formData.get("folderId") ?? "").trim();
  // Tidak revalidate di sini (cubic cloud/actions.ts:59): baris masih
  // pending, listFolder hanya menampilkan confirmed. Halaman segar setelah
  // confirmUploadAction sukses.
  return runAction({ scope: "cloud" }, async ({ userId, orgId }) => {
    const result = await presignUpload(
      userId,
      orgId,
      fileName,
      mimeType,
      sizeBytes,
      folderIdRaw || null,
    );
    return {
      uploadUrl: result.uploadUrl,
      fileId: result.fileId,
      contentType: result.contentType,
    };
  });
}

export async function createFolderAction(
  formData: FormData,
): Promise<ActionResult> {
  const name = String(formData.get("name") ?? "");
  const parentIdRaw = String(formData.get("parentId") ?? "").trim();
  return runAction(
    { scope: "cloud", revalidate: "/cloud" },
    async ({ userId, orgId }) => {
      await createFolder(userId, orgId, name, parentIdRaw || null);
    },
  );
}

export async function deleteFileAction(
  formData: FormData,
): Promise<ActionResult> {
  const fileId = String(formData.get("fileId") ?? "").trim();
  return runAction(
    { scope: "cloud", revalidate: "/cloud" },
    async ({ userId, orgId }) => {
      await deleteFile(userId, orgId, fileId);
    },
  );
}

/** Klien selesai PUT presigned -> verifikasi objek ada di R2. */
export async function confirmUploadAction(
  formData: FormData,
): Promise<ActionResult> {
  const fileId = String(formData.get("fileId") ?? "").trim();
  return runAction(
    { scope: "cloud", revalidate: "/cloud" },
    async ({ userId, orgId }) => {
      await confirmUpload(userId, orgId, fileId);
      return { message: "Unggahan tersimpan." };
    },
  );
}
