"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import {
  ArrowLeft,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  confirmUploadAction,
  createFolderAction,
  deleteFileAction,
  presignUploadAction,
} from "./actions";

export interface FolderRow {
  id: string;
  name: string;
}
export interface FileRow {
  id: string;
  fileName: string;
  mimeType: string;
  size: string;
  uploadedAt: string;
}

/**
 * Browser drive: unggah dua tahap — presign server action memberi PUT URL,
 * klien fetch PUT langsung ke R2, lalu confirmUpload memverifikasi objek.
 * R2 belum dikonfigurasi => pesan setup dari ConfigError lewat toast.
 */
export function CloudBrowser({
  folderId,
  parentFolderId,
  folders,
  files,
}: {
  folderId: string | null;
  /** Induk folder aktif (null saat folder aktif = root atau tanpa induk). */
  parentFolderId?: string | null;
  folders: FolderRow[];
  files: FileRow[];
}) {
  const router = useRouter();
  const [uploading, setUploading] = useState(false);
  const [pending, startTransition] = useTransition();
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = fileInputRef.current;
    const file = input?.files?.[0];
    if (!input || !file) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.set("fileName", file.name);
      fd.set("mimeType", file.type || "application/octet-stream");
      fd.set("sizeBytes", String(file.size));
      if (folderId) fd.set("folderId", folderId);
      const result = await presignUploadAction(fd);
      if (
        !result.ok ||
        !result.uploadUrl ||
        !result.fileId ||
        !result.contentType
      ) {
        toast.error(result.error ?? "Gagal menyiapkan unggahan.");
        return;
      }
      const put = await fetch(result.uploadUrl, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": result.contentType },
      });
      if (!put.ok) {
        toast.error(`Unggahan ke storage gagal (HTTP ${put.status}).`);
        return;
      }
      const cfd = new FormData();
      cfd.set("fileId", result.fileId);
      const confirmed = await confirmUploadAction(cfd);
      if (!confirmed.ok) {
        toast.error(confirmed.error ?? "Verifikasi unggahan gagal.");
        return;
      }
      toast.success("Berkas terunggah.");
      input.value = "";
      router.refresh();
    } finally {
      setUploading(false);
    }
  }

  function createFolder(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    if (folderId) fd.set("parentId", folderId);
    e.currentTarget.reset();
    startTransition(async () => {
      const result = await createFolderAction(fd);
      if (result.ok) {
        toast.success("Folder dibuat.");
        router.refresh();
      } else {
        toast.error(result.error ?? "Gagal.");
      }
    });
  }

  function remove(fileId: string) {
    const fd = new FormData();
    fd.set("fileId", fileId);
    startTransition(async () => {
      const result = await deleteFileAction(fd);
      if (result.ok) {
        toast.success("Berkas dihapus.");
        router.refresh();
      } else {
        toast.error(result.error ?? "Gagal.");
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Unggah Berkas</CardTitle>
            <CardDescription>
              Unggah dokumen langsung ke penyimpanan R2 organisasi.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={upload} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="cloud-file">Berkas</Label>
                <Input
                  id="cloud-file"
                  ref={fileInputRef}
                  type="file"
                  required
                  aria-label="Pilih berkas untuk diunggah"
                />
              </div>
              <Button type="submit" size="sm" disabled={uploading}>
                <Upload className="size-3.5" aria-hidden="true" />
                {uploading ? "Mengunggah…" : "Unggah"}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Folder Baru</CardTitle>
            <CardDescription>
              Kelompokkan dokumen proyek atau departemen dalam folder.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={createFolder} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="cloud-folder">Nama Folder</Label>
                <Input
                  id="cloud-folder"
                  name="name"
                  placeholder="Dokumen HR, Kontrak Klien…"
                  required
                />
              </div>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={pending}
              >
                <FolderPlus className="size-3.5" aria-hidden="true" />
                {pending ? "Menyimpan…" : "Buat Folder"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Isi Folder</CardTitle>
          <CardDescription>
            {folders.length} folder · {files.length} berkas
          </CardDescription>
        </CardHeader>
        <CardContent>
          {/* Daftar hanya dirender bila berisi link induk, folder, atau berkas
              (<ul> kosong tetap dibacakan "list"). role="list" dipasang karena
              WebKit baca <ul> tanpa marker sebagai group. */}
          <div className="space-y-2">
            {(folderId || folders.length > 0 || files.length > 0) && (
              <ul role="list" className="space-y-2" aria-label="Isi folder">
                {folderId && (
                  <li>
                    <Link
                      href={
                        parentFolderId ? `/cloud?f=${parentFolderId}` : "/cloud"
                      }
                      className="inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ArrowLeft className="size-4" aria-hidden="true" />
                      Folder induk
                    </Link>
                  </li>
                )}
                {folders.map((d) => (
                  <li key={d.id}>
                    <Link
                      href={`/cloud?f=${d.id}`}
                      className="flex items-center gap-3 rounded-xl border border-border bg-muted/35 px-3.5 py-2.5 text-sm font-medium text-foreground transition-colors hover:border-border-strong hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-background/60"
                    >
                      <span
                        className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-muted text-brand-muted-foreground"
                        aria-hidden="true"
                      >
                        <Folder className="size-4" />
                      </span>
                      <span className="truncate">{d.name}</span>
                    </Link>
                  </li>
                ))}
                {files.map((f) => (
                  <li
                    key={f.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 px-3.5 py-2.5 text-sm dark:bg-background/60"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-status-neutral-bg text-status-neutral-fg"
                        aria-hidden="true"
                      >
                        <FileText className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate font-medium text-foreground">
                          {f.fileName}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {f.mimeType} · {f.size} · {f.uploadedAt}
                        </p>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => remove(f.id)}
                      aria-label={`Hapus ${f.fileName}`}
                      className="text-muted-foreground hover:text-status-error-fg"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      Hapus
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {folders.length === 0 && files.length === 0 && (
              <EmptyState
                icon={FolderOpen}
                title="Folder kosong"
                description="Unggah berkas pertama atau buat folder baru di atas untuk mulai menyimpan dokumen."
              />
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
