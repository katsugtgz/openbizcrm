import { describe, it, expect } from "vitest";
import {
  findAutoReplyMatch,
  matchAutoReplyRule,
  validateAutoReplyInput,
  MAX_AUTO_REPLY_KEYWORD_LENGTH,
  MAX_AUTO_REPLY_REPLY_LENGTH,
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
