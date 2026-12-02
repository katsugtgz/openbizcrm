import { describe, it, expect } from "vitest";
import {
  findAutoReplyMatch,
  matchAutoReplyRule,
  validateAutoReplyInput,
  MAX_AUTO_REPLY_KEYWORD_LENGTH,
  MAX_AUTO_REPLY_REPLY_LENGTH,
  MAX_REGEX_INPUT_LENGTH,
  type AutoReplyRuleLike,
} from "./match";

function rule(over: Partial<AutoReplyRuleLike> = {}): AutoReplyRuleLike {
  return {
    keyword: "halo",
    matchType: "contains",
    reply: "Halo juga!",
    priority: 100,
    isActive: true,
    ...over,
  };
}

describe("matchAutoReplyRule (pure)", () => {
  it("exact: sama persis (case-insensitive, trim)", () => {
    const r = rule({ matchType: "exact", keyword: "Jam Buka" });
    expect(matchAutoReplyRule(r, "jam buka")).toBe(true);
    expect(matchAutoReplyRule(r, "  JAM BUKA ")).toBe(true);
    expect(matchAutoReplyRule(r, "jam buka ya?")).toBe(false);
  });

  it("contains: substring", () => {
    const r = rule({ matchType: "contains", keyword: "harga" });
    expect(matchAutoReplyRule(r, "Berapa harga paket A?")).toBe(true);
    expect(matchAutoReplyRule(r, "jadwal kirim")).toBe(false);
  });

  it("prefix: awalan saja", () => {
    const r = rule({ matchType: "prefix", keyword: "#info" });
    expect(matchAutoReplyRule(r, "#info jam operasional")).toBe(true);
    expect(matchAutoReplyRule(r, "tolong #info")).toBe(false);
  });

  it("regex: pola valid; pola rusak tidak cocok & tidak melempar", () => {
    const r = rule({ matchType: "regex", keyword: "^order\\s+#?\\d+$" });
    expect(matchAutoReplyRule(r, "order #123")).toBe(true);
    expect(matchAutoReplyRule(r, "orderan")).toBe(false);
    const broken = rule({ matchType: "regex", keyword: "([" });
    expect(matchAutoReplyRule(broken, "apa pun")).toBe(false);
  });

  it("teks kosong / keyword kosong tidak pernah cocok", () => {
    expect(matchAutoReplyRule(rule(), "   ")).toBe(false);
    expect(matchAutoReplyRule(rule({ keyword: "  " }), "halo")).toBe(false);
  });
});

describe("findAutoReplyMatch (pure)", () => {
  it("aturan nonaktif dilewati", () => {
    const rules = [
      rule({ keyword: "halo", isActive: false, reply: "mati" }),
      rule({ keyword: "halo", reply: "hidup" }),
    ];
    expect(findAutoReplyMatch(rules, "halo")?.reply).toBe("hidup");
  });

  it("priority kecil menang walau urutan array belakangan", () => {
    const rules = [
      rule({ keyword: "halo", priority: 200, reply: "umum" }),
      rule({ keyword: "halo kak", priority: 10, reply: "spesifik" }),
    ];
    expect(findAutoReplyMatch(rules, "halo kak")?.reply).toBe("spesifik");
  });

  it("prioritas sama: dibuat duluan (urutan array) menang", () => {
    const rules = [
      rule({ keyword: "halo", priority: 5, reply: "pertama" }),
      rule({ keyword: "halo", priority: 5, reply: "kedua" }),
    ];
    expect(findAutoReplyMatch(rules, "halo")?.reply).toBe("pertama");
  });

  it("tidak ada yang cocok -> null", () => {
    expect(findAutoReplyMatch([rule()], "selamat pagi")).toBeNull();
    expect(findAutoReplyMatch([], "halo")).toBeNull();
  });
});

describe("validateAutoReplyInput (pure)", () => {
  it("menerima input sah", () => {
    expect(
      validateAutoReplyInput({
        keyword: "halo",
        matchType: "contains",
        reply: "Hai!",
        priority: 0,
      }),
    ).toBeNull();
  });

  it("menolak keyword/reply kosong, matchType asing, prioritas negatif", () => {
    expect(
      validateAutoReplyInput({ keyword: " ", matchType: "exact", reply: "x" }),
    ).toBe("Kata kunci wajib diisi.");
    expect(
      validateAutoReplyInput({ keyword: "a", matchType: "exact", reply: "  " }),
    ).toBe("Isi balasan wajib diisi.");
    expect(
      validateAutoReplyInput({ keyword: "a", matchType: "fuzzy", reply: "x" }),
    ).toContain("Jenis cocok");
    expect(
      validateAutoReplyInput({
        keyword: "a",
        matchType: "exact",
        reply: "x",
        priority: -1,
      }),
    ).toContain("Prioritas");
  });

  it("menolak over-length dan regex tidak valid", () => {
    expect(
      validateAutoReplyInput({
        keyword: "k".repeat(MAX_AUTO_REPLY_KEYWORD_LENGTH + 1),
        matchType: "exact",
        reply: "x",
      }),
    ).toContain("maksimal");
    expect(
      validateAutoReplyInput({
        keyword: "a",
        matchType: "exact",
        reply: "r".repeat(MAX_AUTO_REPLY_REPLY_LENGTH + 1),
      }),
    ).toContain("maksimal");
    expect(
      validateAutoReplyInput({
        keyword: "([",
        matchType: "regex",
        reply: "x",
      }),
    ).toBe("Pola regex tidak valid.");
  });
});

describe("keamanan regex (anti-ReDoS, PR #25 match.ts:67)", () => {
  const regex = (keyword: string) => rule({ matchType: "regex", keyword });
  const validate = (keyword: string) =>
    validateAutoReplyInput({ keyword, matchType: "regex", reply: "x" });

  it.each([
    // kuantifier bersarang
    "(a+)+$",
    "(a*)*",
    "([a-z]+)*",
    "(a{1,5})*",
    "(a+b)+",
    "((a+)b)+",
    "([a-zA-Z]+)*$",
    "(?:\\w+\\s?)*$",
    // alternasi di dalam grup berkuantifier
    "(a|a)+$",
    "(a|aa)+$",
    "(\\w|a)+",
    "(?:ab|a)+",
    // backreference
    "(a)\\1",
    "(?<x>a)\\k<x>",
    // lookaround
    "a(?=b)",
    "a(?!b)",
    "(?<=a)b",
    "(?<!a)b",
    // batas pengulangan dan kedalaman grup
    "a{1,99999}",
    "a{51,}",
    "((((((a))))))",
  ])("menolak pola rawan ReDoS: %s", (keyword) => {
    expect(validate(keyword)).toMatch(/^Pola regex tidak aman: .+\.$/);
    // Baris lama di DB (ditulis sebelum validasi ada) tidak pernah cocok.
    expect(matchAutoReplyRule(regex(keyword), "a".repeat(40) + "!")).toBe(
      false,
    );
  });

  it.each([
    ["^(halo|hai)\\b", "Halo kak, apa kabar?", true],
    ["^(halo|hai)\\b", "hallo", false],
    ["harga.*paket", "Berapa HARGAnya untuk paket website?", true],
    ["harga.*paket", "berapa harganya", false],
    ["^order\\s+#?\\d+$", "ORDER #123", true],
    ["^order\\s+#?\\d+$", "orderan", false],
    ["a.b", "axb", true],
    ["a.b", "a\nb", false],
    ["(murah)+", "PROMO murahmurah hari ini", true],
    [
      "(?:\\+?62|0)8\\d{2}[\\s-]?\\d{4}[\\s-]?\\d{3,5}$",
      "+62812-3456-7890",
      true,
    ],
    ["(?:\\+?62|0)8\\d{2}[\\s-]?\\d{4}[\\s-]?\\d{3,5}$", "0812", false],
    ["\\w+@\\w+\\.\\w+", "email saya: Halo@Toko.ID ya", true],
    ["\\S+@\\S+\\.\\S+\\.\\S+\\b", "email: hai@toko.co.id ya", true],
    ["\\S+@\\S+\\.\\S+\\.\\S+\\b", "email: hai@toko", false],
    ["^a{0,50}b$", "a".repeat(50) + "b", true],
    ["^a{0,50}b$", "a".repeat(51) + "b", false],
    ["[\\d.,]+", "Rp 1.250,00", true],
    ["[^a-z]", "5", true],
    ["[^a-z]", "A", false],
    ["\\b(?:buka|tutup)\\b", "jam buka?", true],
    ["x??y", "y", true],
    ["(?<nama>siapa)\\s+kabar", "SIAPA kabar", true],
    ["(((((a)))))", "a", true],
  ] as const)("pola aman tetap pola: %s", (keyword, text, expected) => {
    expect(validate(keyword)).toBeNull();
    expect(matchAutoReplyRule(regex(keyword), text)).toBe(expected);
  });

  it("teks panjang non-cocok selesai cepat (mesin linear-time)", () => {
    // Di mesin backtracking bawaan: `a?` berantai ~2^n detik-menit,
    // `a{0,50}` berantai 4 detik, `a*a*b` 3,8 detik pada 500 karakter.
    const heavy: Array<[string, string, boolean]> = [
      ["a?".repeat(40) + "b", "a".repeat(60), false],
      ["a?".repeat(40) + "b", "a".repeat(40) + "b", true],
      ["(a|aa)".repeat(20) + "z", "a".repeat(60), false],
      ["a{0,50}a{0,50}a{0,50}b", "a".repeat(150), false],
      ["a{0,50}a{0,50}a{0,50}b", "a".repeat(120) + "b", true],
      ["a*a*a*b", "a".repeat(500), false],
      // 401 karakter: di bawah potongan MAX_REGEX_INPUT_LENGTH, jadi "!"
      // di akhir masih ikut diuji.
      ["^\\w+\\s*\\w+\\s*\\w+$", "a".repeat(400) + "!", false],
      ["^.*\\d+.*$", "7".repeat(500), true],
    ];
    for (const [keyword, text, expected] of heavy) {
      expect(validate(keyword)).toBeNull();
      expect(matchAutoReplyRule(regex(keyword), text)).toBe(expected);
    }
  }, 3000);

  it("teks masuk dipotong ke MAX_REGEX_INPUT_LENGTH karakter", () => {
    expect(MAX_REGEX_INPUT_LENGTH).toBe(500);
    const r = regex("harga$");
    expect(matchAutoReplyRule(r, "x".repeat(495) + "harga")).toBe(true);
    expect(matchAutoReplyRule(r, "x".repeat(500) + "harga")).toBe(false);
  });

  it("hasil identik dengan RegExp bawaan (tabel + acak berbibit)", () => {
    const seeded = (seed: number) => () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const rand = seeded(20251202);
    const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!;
    const ATOMS = [
      "a",
      "b",
      "A",
      "B",
      "_",
      "1",
      " ",
      "-",
      "!",
      "\\.",
      "\\n",
      "\\x41",
      "\\u0062",
      "\\d",
      "\\w",
      "\\s",
      "\\S",
      "[ab]",
      "[^a]",
      "[a-c1-3]",
      "[\\w-]",
      "[\\d\\s]",
      ".",
      "\\b",
    ];
    const QUANTS = [
      "",
      "",
      "?",
      "*",
      "+",
      "*?",
      "{0,2}",
      "{1,3}",
      "{2}",
      "{0,}",
    ];
    const gen = (depth: number): string => {
      let out = "";
      const n = 1 + Math.floor(rand() * 3);
      for (let k = 0; k < n; k++) {
        let atom =
          depth > 0 && rand() < 0.25
            ? pick(["(", "(?:", "(?<n>"]) +
              gen(depth - 1) +
              "|" +
              gen(depth - 1) +
              ")"
            : pick(ATOMS);
        if (rand() < 0.1) atom = pick(["^", "$"]) + atom;
        out += atom + pick(QUANTS);
      }
      return out;
    };
    const TEXT = "aAbB_1 -!\n\t.";
    let compared = 0;
    for (let s = 0; s < 4000; s++) {
      const keyword = gen(2);
      if (validate(keyword) !== null) continue; // pola ditolak: tak perlu identik
      for (let t = 0; t < 4; t++) {
        // Karakter pertama bukan spasi: teks tidak habis ter-trim. Oracle
        // memakai pola dan teks ter-trim, sama seperti perilaku lama.
        let text = pick(["a", "b", "A", "1", "!", "_"]);
        const len = Math.floor(rand() * 8);
        for (let j = 0; j < len; j++)
          text += TEXT[Math.floor(rand() * TEXT.length)];
        expect(matchAutoReplyRule(regex(keyword), text)).toBe(
          new RegExp(keyword.trim(), "i").test(text.trim()),
        );
      }
      compared += 1;
    }
    expect(compared).toBeGreaterThan(500);
  });
});
