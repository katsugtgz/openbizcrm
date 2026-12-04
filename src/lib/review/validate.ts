import type { ReviewFormField } from "@/db/schema";

/** Tipe field form 360 yang didukung UI maupun validator server. */
export const FIELD_TYPES: ReadonlySet<string> = new Set([
  "text",
  "textarea",
  "number",
  "select",
  "checkbox",
]);

/** Validasi bentuk definisi field form (murni, dipakai create/update/parse). */
export function validateFieldDefs(fields: ReviewFormField[]): string | null {
  if (!Array.isArray(fields)) return "Field harus berupa daftar.";
  const seen = new Set<string>();
  for (const item of fields) {
    if (typeof item !== "object" || item === null) {
      return "Definisi field harus berupa objek.";
    }
    const f = item as Partial<ReviewFormField>;
    if (typeof f.key !== "string" || !/^[a-z0-9_]+$/i.test(f.key)) {
      return `Key field tidak valid: ${String(f.key)}`;
    }
    if (seen.has(f.key)) return `Key field duplikat: ${f.key}`;
    seen.add(f.key);
    if (typeof f.label !== "string" || !f.label.trim()) {
      return `Label field "${f.key}" wajib diisi.`;
    }
    if (typeof f.type !== "string" || !FIELD_TYPES.has(f.type)) {
      return `Tipe field tidak dikenal: ${String(f.type)}`;
    }
    if (
      f.type === "select" &&
      (!Array.isArray(f.options) ||
        f.options.length === 0 ||
        f.options.some((o) => typeof o !== "string" || !o.trim()))
    ) {
      return `Field select "${f.key}" wajib punya daftar opsi string.`;
    }
    if (f.type === "number") {
      if (
        f.min !== undefined &&
        (typeof f.min !== "number" || !Number.isFinite(f.min))
      ) {
        return `Nilai min pada field "${f.key}" harus berupa angka.`;
      }
      if (
        f.max !== undefined &&
        (typeof f.max !== "number" || !Number.isFinite(f.max))
      ) {
        return `Nilai max pada field "${f.key}" harus berupa angka.`;
      }
      if (f.min !== undefined && f.max !== undefined && f.min > f.max) {
        return `Nilai min pada field "${f.key}" tidak boleh melebihi max.`;
      }
    }
  }
  return null;
}

/**
 * Definisi field form 360 masuk sebagai JSON string dari form (dinamis).
 * Seluruh definisi ditolak bila array kosong atau SATU item pun gagal
 * validasi — filter diam bisa menyimpan form tanpa pertanyaan atau label
 * undefined.
 */
export function parseFieldsJson(raw: string): ReviewFormField[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    if (validateFieldDefs(parsed as ReviewFormField[]) !== null) return null;
    return parsed as ReviewFormField[];
  } catch {
    return null;
  }
}

/**
 * Validasi jawaban form penilaian (murni): return errors map key -> pesan.
 * Map kosong = valid. Key tak dikenal di jawaban diabaikan (agregasi pun
 * hanya menghitung key field "number" dari definisi form). Error map tanpa
 * prototype supaya key `__proto__` tetap menjadi entri biasa, bukan
 * men-set prototype objek.
 */
export function validateAnswers(
  fields: ReviewFormField[],
  answers: Record<string, unknown>,
): Record<string, string> {
  const errors: Record<string, string> = Object.create(null);

  for (const f of fields) {
    const raw = answers[f.key];
    const filled =
      raw !== undefined &&
      raw !== null &&
      String(raw).trim() !== "" &&
      raw !== false;

    if (f.required && !filled) {
      errors[f.key] = `${f.label} wajib diisi.`;
      continue;
    }
    if (!filled) continue; // opsional kosong: bebas

    switch (f.type) {
      case "text":
      case "textarea":
        if (typeof raw !== "string" && typeof raw !== "number") {
          errors[f.key] = `${f.label} harus berupa teks.`;
        }
        break;
      case "number": {
        // Hanya number atau string angka; boolean/array/object ditolak
        // (boolean true bukan skor 1).
        const n =
          typeof raw === "number"
            ? raw
            : typeof raw === "string"
              ? Number(raw.trim())
              : NaN;
        if (!Number.isSafeInteger(n)) {
          errors[f.key] = `${f.label} harus angka bulat.`;
        } else if (
          (f.min !== undefined && n < f.min) ||
          (f.max !== undefined && n > f.max)
        ) {
          errors[f.key] =
            `${f.label} harus antara ${f.min ?? "-∞"} dan ${f.max ?? "∞"}.`;
        }
        break;
      }
      case "select":
        if (!f.options || !f.options.includes(String(raw))) {
          errors[f.key] =
            `${f.label} harus salah satu dari: ${(f.options ?? []).join(", ")}.`;
        }
        break;
      case "checkbox":
        if (typeof raw !== "boolean") {
          errors[f.key] = `${f.label} harus berupa centang.`;
        }
        break;
    }
  }
  return errors;
}
