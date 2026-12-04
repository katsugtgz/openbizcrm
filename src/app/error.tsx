"use client";

import { useEffect } from "react";
import Link from "next/link";
import { TriangleAlertIcon } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";

/**
 * Batas error global root untuk route di luar (app) maupun kegagalan
 * di atas segmen (app).
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main
      role="alert"
      className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground"
    >
      <div className="w-full max-w-md">
        <EmptyState
          icon={TriangleAlertIcon}
          title="Halaman gagal ditampilkan"
          description="Terjadi kendala tak terduga saat memuat halaman. Coba lagi atau kembali ke dasbor."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button autoFocus onClick={() => reset()}>
                Coba lagi
              </Button>
              <Button asChild variant="outline">
                <Link href="/dashboard">Kembali ke Dasbor</Link>
              </Button>
            </div>
          }
        />
      </div>
    </main>
  );
}
