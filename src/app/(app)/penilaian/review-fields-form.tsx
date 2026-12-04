"use client";

import type { ReactNode } from "react";
import type { ReviewFormField } from "@/db/schema";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

/**
 * Kumpulkan jawaban form dari FormData sesuai tipe tiap field.
 * Number kosong dipertahankan "" (bukan Number("") === 0) agar validasi
 * min/required tidak tertipu oleh angka nol palsu.
 */
export function collectFieldAnswers(
  fields: ReviewFormField[],
  fd: FormData,
): Record<string, unknown> {
  const answers: Record<string, unknown> = {};
  for (const f of fields) {
    const raw = fd.get(f.key);
    if (f.type === "checkbox") answers[f.key] = raw === "on";
    else if (f.type === "number")
      answers[f.key] = raw === null || raw === "" ? "" : Number(raw);
    else answers[f.key] = raw ?? "";
  }
  return answers;
}

/**
 * Form pengisian field penilaian 360 bersama (text/textarea/number/select/checkbox),
 * dipakai oleh modal penilai internal (/penilaian) dan tautan publik (/r/[slug]).
 */
export function ReviewFieldsForm({
  fields,
  idPrefix,
  header,
  footer,
  onSubmitAnswers,
}: {
  fields: ReviewFormField[];
  idPrefix: string;
  header?: ReactNode;
  footer: ReactNode;
  onSubmitAnswers: (answers: Record<string, unknown>) => void;
}) {
  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const answers = collectFieldAnswers(fields, new FormData(e.currentTarget));
    onSubmitAnswers(answers);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {header}
      {fields.map((f) => {
        const inputId = `${idPrefix}-${f.key}`;
        return (
          <div key={f.key} className="space-y-2">
            {f.type === "checkbox" ? (
              <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                <Checkbox
                  name={f.key}
                  required={f.required}
                  aria-label={f.label}
                />
                {f.label}
                {f.required && <span className="text-destructive">*</span>}
              </label>
            ) : (
              <>
                <Label htmlFor={inputId}>
                  {f.label}
                  {f.required && <span className="text-destructive"> *</span>}
                </Label>
                {f.type === "textarea" && (
                  <Textarea
                    id={inputId}
                    name={f.key}
                    required={f.required}
                    aria-label={f.label}
                    rows={4}
                  />
                )}
                {f.type === "text" && (
                  <Input
                    id={inputId}
                    name={f.key}
                    required={f.required}
                    aria-label={f.label}
                  />
                )}
                {f.type === "number" && (
                  <Input
                    id={inputId}
                    name={f.key}
                    type="number"
                    min={f.min}
                    max={f.max}
                    required={f.required}
                    aria-label={f.label}
                    className="tabular-nums"
                  />
                )}
                {f.type === "select" && (
                  <NativeSelect
                    id={inputId}
                    name={f.key}
                    required={f.required}
                    aria-label={f.label}
                  >
                    <option value="">— Pilih —</option>
                    {(f.options ?? []).map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </>
            )}
          </div>
        );
      })}
      {footer}
    </form>
  );
}
