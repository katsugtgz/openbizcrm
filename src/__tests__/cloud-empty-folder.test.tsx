import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/app/(app)/cloud/actions", () => ({
  confirmUploadAction: vi.fn(),
  createFolderAction: vi.fn(),
  deleteFileAction: vi.fn(),
  presignUploadAction: vi.fn(),
}));

import { CloudBrowser } from "@/app/(app)/cloud/cloud-browser";

/**
 * An empty root folder has no parent link either, so nothing is listed: a
 * bare <ul role="list"> would still be announced as "list" by screen readers.
 */
describe("cloud browser: empty root folder", () => {
  it("shows the empty banner and renders no list", () => {
    render(
      <CloudBrowser
        folderId={null}
        parentFolderId={null}
        folders={[]}
        files={[]}
      />,
    );

    expect(screen.getByText("Folder kosong")).toBeInTheDocument();
    // Tanpa nama: list tanpa aria-label pun tetap terhitung sebagai list.
    expect(screen.queryByRole("list")).toBeNull();
  });
});
