"use client";

import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { formatIDR } from "@/lib/money";
import { useOpenTimeValue } from "@/hooks/use-open-time-value";
import { previewPayrollAction, runPayrollAction } from "./actions";

const MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

interface Preview {
  employeeCount: number;
  totalBruto: number;
  totalNet: number;
  month: number;
  year: number;
}

/** "Jalankan Payroll": pilih periode, lihat preview total, konfirmasi. */
export function RunPayrollDialog({
  now: serverNow,
}: {
  /** Stempel waktu dari server (ms); nilai awal sama di server dan di klien. */
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const openedAt = useOpenTimeValue(serverNow, () => Date.now());
  // Goes up every time the dialog is opened or closed. Action responses from
  // a past session are ignored, so an old preview/error does not show up in
  // the new session (dialog closed and reopened while an action is still
  // running).
  const sessionRef = useRef(0);
  const now = new Date(openedAt.value);

  // Cancel/X/Escape/success go through the same path, so the preview and
  // error are cleared too whenever the dialog changes state.
  function handleOpenChange(next: boolean) {
    setOpen(next);
    openedAt.onOpen(next);
    sessionRef.current++;
    setPreview(null);
    setError(null);
  }

  // onSubmit + preventDefault (bukan form action): React 19 me-reset input
  // tak terkontrol setelah action selesai, jadi Bulan/Tahun lompat kembali ke
  // nilai default sementara preview (dan konfirmasi) memakai periode yang
  // dipilih pengguna.
  function loadPreview(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    setError(null);
    setPreview(null);
    const session = sessionRef.current;
    startTransition(async () => {
      const result = await previewPayrollAction(formData);
      if (session !== sessionRef.current) return;
      if (result.ok) setPreview(result.preview);
      else setError(result.error);
    });
  }

  function run(formData: FormData) {
    const session = sessionRef.current;
    startTransition(async () => {
      const result = await runPayrollAction(formData);
      if (!result.ok) {
        // Dialog tetap terbuka supaya pesan error (yang ada di dalam dialog) terlihat.
        // Toast juga: dialog bisa saja sudah ditutup pengguna saat run masih berjalan.
        toast.error(result.error);
        // Only the session that started the run shows the message inside the
        // dialog. Opening the dialog already clears `error`, so a late error
        // never waits for the next opening; what this guard stops is a run
        // that fails after the dialog was reopened while it was still going,
        // so its error does not sit under the new form.
        if (session !== sessionRef.current) return;
        setError(result.error);
        setPreview(null);
        return;
      }
      // Close first so the confirmation is gone before the page navigates:
      // during the transition the button can be pressed again and a second run
      // fails with "sudah ada".
      // Only the session that started the run is closed: one opened again
      // while the run was going does not belong to this answer. The page
      // still moves on to the result.
      if (session === sessionRef.current) handleOpenChange(false);
      window.location.href = result.redirectTo;
    });
  }

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogTrigger asChild>
          <Button>Jalankan Payroll</Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Jalankan Payroll</DialogTitle>
            <DialogDescription>
              Pilih periode, tinjau total, lalu konfirmasi.
            </DialogDescription>
          </DialogHeader>
          {/* Di ponsel bulan memakai satu baris penuh: dengan huruf 16px (agar
              iOS tidak meng-zoom saat fokus) "Desember" tidak muat di samping
              tahun dan tombol. */}
          <form
            id="run-form"
            onSubmit={loadPreview}
            className="flex flex-wrap items-end gap-3"
          >
            <div className="w-full space-y-1 sm:w-auto sm:flex-1">
              <Label htmlFor="dialog-month">Bulan</Label>
              <NativeSelect
                id="dialog-month"
                name="month"
                defaultValue={now.getMonth() + 1}
              >
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1">
              <Label htmlFor="dialog-year">Tahun</Label>
              <Input
                id="dialog-year"
                name="year"
                type="number"
                defaultValue={now.getFullYear()}
                className="w-24"
              />
            </div>
            <Button type="submit" variant="outline" disabled={pending}>
              {pending ? "Menghitung…" : "Tinjau"}
            </Button>
          </form>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          {preview && (
            <div className="space-y-1 rounded-md border p-3 text-sm">
              <p className="text-muted-foreground">
                Karyawan aktif: {preview.employeeCount}
              </p>
              <p className="flex justify-between">
                <span>Total bruto</span>
                <span className="tabular-nums">
                  {formatIDR(preview.totalBruto)}
                </span>
              </p>
              <p className="flex justify-between font-medium">
                <span>Total diterima (net)</span>
                <span className="tabular-nums">
                  {formatIDR(preview.totalNet)}
                </span>
              </p>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => handleOpenChange(false)}>
              Batal
            </Button>
            <form action={run} className="contents">
              {preview && (
                <>
                  <input type="hidden" name="month" value={preview.month} />
                  <input type="hidden" name="year" value={preview.year} />
                  <Button type="submit" disabled={pending}>
                    {pending ? "Menjalankan…" : "Konfirmasi Jalankan"}
                  </Button>
                </>
              )}
            </form>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
