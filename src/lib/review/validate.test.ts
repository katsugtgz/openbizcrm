import { describe, expect, it } from "vitest";
import {
  FIELD_TYPES,
  parseFieldsJson,
  validateAnswers,
  validateFieldDefs,
} from "./validate";
import type { ReviewFormField } from "@/db/schema";

const fields: ReviewFormField[] = [
  { key: "nama", label: "Nama", type: "text", required: true },
  { key: "komentar", label: "Komentar", type: "textarea", required: true },
  {
    key: "skor",
    label: "Skor",
    type: "number",
    required: true,
    min: 1,
    max: 5,
  },
  {
    key: "peran",
    label: "Peran",
    type: "select",
    required: true,
    options: ["dev", "qa"],
  },
  { key: "setuju", label: "Setuju", type: "checkbox" },
  { key: "opsi", label: "Opsional", type: "text" },
];

describe("validateAnswers", () => {
  it("lolos untuk jawaban lengkap dan valid", () => {
    const errors = validateAnswers(fields, {
      nama: "Andi",
      komentar: "Bagus",
      skor: 4,
      peran: "dev",
      setuju: true,
    });
    expect(errors).toEqual({});
  });

  it("wajib kosong -> error per field", () => {
    const errors = validateAnswers(fields, {});
    expect(errors.nama).toBeTruthy();
    expect(errors.komentar).toBeTruthy();
    expect(errors.skor).toBeTruthy();
    expect(errors.peran).toBeTruthy();
    // Tidak wajib: bebas.
    expect(errors.setuju).toBeUndefined();
    expect(errors.opsi).toBeUndefined();
  });

  it("teks kosong/whitespace dianggap tidak diisi", () => {
    const errors = validateAnswers(fields, { nama: "   ", komentar: "" });
    expect(errors.nama).toBeTruthy();
    expect(errors.komentar).toBeTruthy();
  });

  it("angka di luar rentang / desimal ditolak", () => {
    expect(validateAnswers(fields, { skor: 0 }).skor).toBeTruthy();
    expect(validateAnswers(fields, { skor: 6 }).skor).toBeTruthy();
    expect(validateAnswers(fields, { skor: 3.5 }).skor).toBeTruthy();
    expect(validateAnswers(fields, { skor: 5 }).skor).toBeUndefined();
  });

  it("angka non-angka ditolak", () => {
    expect(validateAnswers(fields, { skor: "empat" }).skor).toBeTruthy();
  });

  it("pilihan di luar opsi ditolak", () => {
    expect(validateAnswers(fields, { peran: "manager" }).peran).toBeTruthy();
    expect(validateAnswers(fields, { peran: "qa" }).peran).toBeUndefined();
  });

  it("field tanpa opsi (select rusak) ditolak", () => {
    const broken: ReviewFormField[] = [
      { key: "p", label: "P", type: "select", required: true },
    ];
    expect(validateAnswers(broken, { p: "apa pun" }).p).toBeTruthy();
  });

  it("unknown field di jawaban diabaikan", () => {
    const errors = validateAnswers(fields, {
      nama: "X",
      komentar: "y",
      skor: 3,
      peran: "dev",
      asing: "apa pun",
    });
    expect(Object.keys(errors)).toEqual([]);
  });

  it("boolean bukan angka: true tidak jadi skor 1", () => {
    expect(validateAnswers(fields, { skor: true }).skor).toBeTruthy();
    expect(validateAnswers(fields, { skor: false }).skor).toBeTruthy();
  });

  it("field `__proto__` tidak merusak map error", () => {
    const proto: ReviewFormField[] = [
      { key: "__proto__", label: "Proto", type: "text", required: true },
    ];
    const errors = validateAnswers(proto, {});
    expect(Object.hasOwn(errors, "__proto__")).toBe(true);
    expect(errors.__proto__).toBeTruthy();
  });
});

describe("FIELD_TYPES", () => {
  it("memiliki tepat lima tipe field kanonik", () => {
    expect([...FIELD_TYPES].sort()).toEqual([
      "checkbox",
      "number",
      "select",
      "text",
      "textarea",
    ]);
  });
});

describe("validateFieldDefs", () => {
  it("lolos untuk semua lima tipe field yang valid", () => {
    expect(validateFieldDefs(fields)).toBeNull();
  });

  it("menolak non-array atau elemen bukan objek", () => {
    expect(
      validateFieldDefs("bukan" as unknown as ReviewFormField[]),
    ).toBeTruthy();
    expect(
      validateFieldDefs([null] as unknown as ReviewFormField[]),
    ).toBeTruthy();
  });

  it("menolak key kosong, berkarakter ilegal, atau duplikat", () => {
    expect(
      validateFieldDefs([{ key: "", label: "A", type: "text" }]),
    ).toBeTruthy();
    expect(
      validateFieldDefs([{ key: "skor-1", label: "A", type: "text" }]),
    ).toBeTruthy();
    expect(
      validateFieldDefs([{ key: "skor 1", label: "A", type: "text" }]),
    ).toBeTruthy();
    expect(
      validateFieldDefs([
        { key: "dup", label: "A", type: "text" },
        { key: "dup", label: "B", type: "text" },
      ]),
    ).toBeTruthy();
  });

  it("menolak label kosong atau tipe tak dikenal", () => {
    expect(
      validateFieldDefs([{ key: "a", label: "   ", type: "text" }]),
    ).toBeTruthy();
    expect(
      validateFieldDefs([
        { key: "a", label: "A", type: "date" as ReviewFormField["type"] },
      ]),
    ).toBeTruthy();
  });

  it("menolak select tanpa opsi valid atau opsi kosong/non-string", () => {
    expect(
      validateFieldDefs([{ key: "p", label: "P", type: "select" }]),
    ).toBeTruthy();
    expect(
      validateFieldDefs([
        { key: "p", label: "P", type: "select", options: [] },
      ]),
    ).toBeTruthy();
    expect(
      validateFieldDefs([
        { key: "p", label: "P", type: "select", options: ["  "] },
      ]),
    ).toBeTruthy();
    expect(
      validateFieldDefs([
        {
          key: "p",
          label: "P",
          type: "select",
          options: [123 as unknown as string],
        },
      ]),
    ).toBeTruthy();
  });

  it("menolak number dengan min/max non-numerik atau min > max", () => {
    expect(
      validateFieldDefs([
        {
          key: "n",
          label: "N",
          type: "number",
          min: "1" as unknown as number,
        },
      ]),
    ).toBeTruthy();
    expect(
      validateFieldDefs([
        { key: "n", label: "N", type: "number", min: 5, max: 1 },
      ]),
    ).toBeTruthy();
  });
});

describe("parseFieldsJson", () => {
  it("mengurai JSON valid menjadi daftar field", () => {
    const parsed = parseFieldsJson(JSON.stringify(fields));
    expect(parsed).toEqual(fields);
  });

  it("menolak JSON rusak, non-array, atau array kosong", () => {
    expect(parseFieldsJson("{")).toBeNull();
    expect(parseFieldsJson("{}")).toBeNull();
    expect(parseFieldsJson("[]")).toBeNull();
  });

  it("menolak seluruh definisi bila satu item gagal validasi", () => {
    expect(
      parseFieldsJson(
        JSON.stringify([
          { key: "ok", label: "OK", type: "text" },
          { key: "bad-key", label: "Bad", type: "text" },
        ]),
      ),
    ).toBeNull();
    expect(
      parseFieldsJson(
        JSON.stringify([
          { key: "ok", label: "OK", type: "text" },
          { key: "sel", label: "Pilih", type: "select", options: [] },
        ]),
      ),
    ).toBeNull();
    expect(
      parseFieldsJson(
        JSON.stringify([
          { key: "a", label: "A", type: "text" },
          { key: "a", label: "B", type: "text" },
        ]),
      ),
    ).toBeNull();
    expect(
      parseFieldsJson(
        JSON.stringify([{ key: "a", label: " ", type: "text" }]),
      ),
    ).toBeNull();
  });
});
