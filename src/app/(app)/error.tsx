"use client";

import { useEffect } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";

/**
 * Batas error untuk seluruh area yang sudah login: error render di sebuah
 * halaman (mis. dari dialog) tidak lagi menghapus seluruh halaman. Shell
 * tetap tampil dan pengguna bisa mencoba lagi. Melindungi page dan layout di
 * bawah (app), bukan layout.tsx/template.tsx segmen ini sendiri.
 */
export default function AppError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  // Without this, a render failure in production is not recorded anywhere.
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div role="alert">
      <EmptyState
        icon={TriangleAlertIcon}
        title="Halaman gagal ditampilkan"
        description="Input yang belum disimpan di halaman ini hilang. Coba lagi; kalau tetap gagal, muat ulang halaman."
        // Fokus langsung ke tombol: elemen yang tadinya fokus (mis. input dialog)
        // sudah dilepas, dan pengguna keyboard tidak perlu men-tab lewat shell.
        action={
          <Button autoFocus onClick={() => retry()}>
            Coba lagi
          </Button>
        }
      />
    </div>
  );
}
