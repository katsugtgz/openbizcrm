"use client";

import { useState, useTransition } from "react";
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
import type { ReviewFormField } from "@/db/schema";
import {
  closeFormAction,
  closePeriodAction,
  publishFormAction,
  submitResponseAction,
  type ActionResult,
} from "./actions";
import { ReviewFieldsForm } from "./review-fields-form";

/** Publish / tutup form; link publik muncul setelah publish. */
export function ReviewFormActions({
  form,
}: {
  form: { id: string; status: string; slug: string | null };
}) {
  const [pending, startTransition] = useTransition();

  function run(action: (fd: FormData) => Promise<ActionResult>) {
    const fd = new FormData();
    fd.set("id", form.id);
    startTransition(async () => {
      const result = await action(fd);
      if (result.ok) toast.success(result.message ?? "Berhasil.");
      else toast.error(result.error ?? "Gagal.");
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {form.status === "draft" && (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => run(publishFormAction)}
        >
          Terbitkan
        </Button>
      )}
      {form.status === "active" && (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => run(closeFormAction)}
        >
          Tutup
        </Button>
      )}
      {form.slug && (
        <span
          className="text-xs text-muted-foreground"
          title="Pengisian publik butuh tautan ber-token per penilai (/r/<slug>?a=<assignmentId>); penilai internal mengisi lewat halaman ini"
        >
          Pratinjau: /r/{form.slug}
        </span>
      )}
    </div>
  );
}

/** Tutup periode -> agregat rata-rata ditulis. */
export function PeriodActions({ period }: { period: { id: string } }) {
  const [pending, startTransition] = useTransition();

  function close() {
    const fd = new FormData();
    fd.set("id", period.id);
    startTransition(async () => {
      const result = await closePeriodAction(fd);
      if (result.ok) toast.success(result.message ?? "Periode ditutup.");
      else toast.error(result.error ?? "Gagal.");
    });
  }

  return (
    <Button size="sm" variant="outline" disabled={pending} onClick={close}>
      Tutup Periode
    </Button>
  );
}

/** Dialog isi penilaian internal memakai ReviewFieldsForm bersama. */
export function SubmitReviewForm({
  assignmentId,
  fields,
}: {
  assignmentId: string;
  fields: ReviewFormField[];
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function submit(answers: Record<string, unknown>) {
    const payload = new FormData();
    payload.set("assignmentId", assignmentId);
    payload.set("answers", JSON.stringify(answers));
    startTransition(async () => {
      const result = await submitResponseAction(payload);
      if (result.ok) {
        setOpen(false);
        toast.success(result.message ?? "Terkirim.");
      } else {
        toast.error(result.error ?? "Gagal.");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">Isi</Button>
      </DialogTrigger>
      <DialogContent>
        <ReviewFieldsForm
          fields={fields}
          idPrefix={assignmentId}
          onSubmitAnswers={submit}
          header={
            <DialogHeader>
              <DialogTitle>Isi Penilaian</DialogTitle>
              <DialogDescription>
                Isi semua pertanyaan sesuai form penilaian.
              </DialogDescription>
            </DialogHeader>
          }
          footer={
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                Batal
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? "Mengirim..." : "Kirim"}
              </Button>
            </DialogFooter>
          }
        />
      </DialogContent>
    </Dialog>
  );
}
