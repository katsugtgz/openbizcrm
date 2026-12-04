import { notFound } from "next/navigation";
import { formatWIB } from "@/lib/date";
import { isUuid } from "@/lib/org-scope";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import { driveUsageBytes, listFolderWithParent } from "@/lib/drive/service";
import { PageHeader } from "@/components/page-header";
import { CloudBrowser } from "./cloud-browser";

export const metadata = { title: "Cloud" };

function formatBytes(n: number): string {
  // Basis 1024 (cubic cloud/page.tsx:10) — kuota di-enforce biner (10 GiB),
  // tampilan harus pakai unit yang sama.
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GiB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KiB`;
  return `${n} B`;
}

export const instant = false;

export default async function CloudPage({
  searchParams,
}: {
  searchParams: Promise<{ f?: string }>;
}) {
  const [{ f: folderId }, { userId, orgId }] = await Promise.all([
    searchParams,
    requireWorkspaceSession("member"),
  ]);
  if (folderId && !isUuid(folderId)) notFound();

  const [entry, used] = await Promise.all([
    listFolderWithParent(userId, orgId, folderId ?? null),
    driveUsageBytes(orgId),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Ruang Kerja"
        title="Cloud"
        description={`Penyimpanan berkas organisasi (${formatBytes(used)} / 10 GiB). Unggahan presigned langsung ke R2.`}
      />
      {entry.truncated && (
        <p className="text-xs text-muted-foreground">
          Menampilkan 200 folder/berkas pertama (batas baca) — paginasi
          menyusul.
        </p>
      )}
      <CloudBrowser
        folderId={folderId ?? null}
        parentFolderId={entry.parentFolderId}
        folders={entry.folders.map((d) => ({ id: d.id, name: d.name }))}
        files={entry.files.map((f) => ({
          id: f.id,
          fileName: f.fileName,
          mimeType: f.mimeType,
          size: formatBytes(f.sizeBytes),
          uploadedAt: formatWIB(f.createdAt),
        }))}
      />
    </div>
  );
}
