"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { submitPublicResponseAction } from "@/app/(app)/penilaian/actions";
import { ReviewFieldsForm } from "@/app/(app)/penilaian/review-fields-form";
import type { ReviewFormField } from "@/db/schema";

/**
 * Form pengisian publik (tanpa login): memakai ReviewFieldsForm bersama lalu
 * mengirim jawaban sebagai JSON ke action publik.
 */
export function PublicSubmit({
  slug,
  assignmentId,
  fields,
}: {
  slug: string;
  assignmentId: string;
  fields: ReviewFormField[];
}) {
  const [pending, startTransition] = useTransition();
  const [done, setDone] = useState(false);

  function submit(answers: Record<string, unknown>) {
    const payload = new FormData();
    payload.set("slug", slug);
    payload.set("assignmentId", assignmentId);
    payload.set("answers", JSON.stringify(answers));
    startTransition(async () => {
      const result = await submitPublicResponseAction(payload);
      if (result.ok) {
        setDone(true);
        toast.success(result.message ?? "Terkirim.");
      } else {
        toast.error(result.error ?? "Gagal.");
      }
    });
  }

  if (done) {
    return (
      <p className="rounded-xl border border-status-success-border bg-status-success-bg p-4 text-sm text-status-success-fg">
        Terima kasih, penilaian Anda sudah diterima.
      </p>
    );
  }

  return (
    <ReviewFieldsForm
      fields={fields}
      idPrefix="pub"
      onSubmitAnswers={submit}
      footer={
        <Button type="submit" disabled={pending}>
          {pending ? "Mengirim..." : "Kirim Penilaian"}
        </Button>
      }
    />
  );
}
