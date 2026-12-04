import Link from "next/link";
import { FileQuestionIcon } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <div className="w-full max-w-md">
        <EmptyState
          icon={FileQuestionIcon}
          title="Halaman tidak ditemukan"
          description="Tautan yang Anda buka tidak tersedia atau sudah dipindahkan."
          action={
            <Button asChild>
              <Link href="/dashboard">Kembali ke Dasbor</Link>
            </Button>
          }
        />
      </div>
    </main>
  );
}
