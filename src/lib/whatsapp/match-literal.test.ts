import { describe, it, expect } from "vitest";
import {
  matchAutoReplyRule,
  validateAutoReplyInput,
  type AutoReplyRuleLike,
} from "./match";

/**
 * Karakteristik: meta-karakter regex hanya bermakna pada matchType `regex`
 * (pola sadar dari admin — docs/whatsapp-rollout.md). Jenis literal
 * (exact/contains/prefix) mencocokkan kata kunci apa adanya dan tidak pernah
 * membangun RegExp dari kata kunci.
 */
const META: Array<{
  keyword: string;
  /** Teks yang hanya cocok bila kata kunci dibaca sebagai regex. */
  regexOnly: string;
}> = [
  { keyword: "promo (murah)+", regexOnly: "promo murahmurah" },
  { keyword: "a.b", regexOnly: "axb" },
  { keyword: "harga.*murah", regexOnly: "harga murah" },
  { keyword: "[stok] habis", regexOnly: "s habis" },
];

function rule(over: Partial<AutoReplyRuleLike>): AutoReplyRuleLike {
  return {
    keyword: "halo",
    matchType: "contains",
    reply: "Halo juga!",
    priority: 100,
    isActive: true,
    ...over,
  };
}

describe("kata kunci bermeta-karakter pada jenis literal", () => {
  it.each(META)(
    "contains: %s dicocokkan apa adanya",
    ({ keyword, regexOnly }) => {
      const r = rule({ matchType: "contains", keyword });
      expect(matchAutoReplyRule(r, `Info ${keyword} hari ini`)).toBe(true);
      expect(
        matchAutoReplyRule(r, `Info ${keyword.toUpperCase()} hari ini`),
      ).toBe(true);
      expect(matchAutoReplyRule(r, regexOnly)).toBe(false);
    },
  );

  it.each(META)("exact: %s harus sama persis", ({ keyword, regexOnly }) => {
    const r = rule({ matchType: "exact", keyword });
    expect(matchAutoReplyRule(r, `  ${keyword}  `)).toBe(true);
    expect(matchAutoReplyRule(r, regexOnly)).toBe(false);
  });

  it.each(META)("prefix: %s harus jadi awalan", ({ keyword, regexOnly }) => {
    const r = rule({ matchType: "prefix", keyword });
    expect(matchAutoReplyRule(r, `${keyword}?`)).toBe(true);
    expect(matchAutoReplyRule(r, regexOnly)).toBe(false);
  });

  it.each(META)(
    "validasi: %s sah untuk jenis literal (bukan pola)",
    ({ keyword }) => {
      for (const matchType of ["exact", "contains", "prefix"] as const) {
        expect(
          validateAutoReplyInput({ keyword, matchType, reply: "x" }),
        ).toBeNull();
      }
    },
  );
});

describe("matchType regex tetap pola (sadar, admin)", () => {
  it("sintaks regex tetap berlaku", () => {
    expect(
      matchAutoReplyRule(
        rule({ matchType: "regex", keyword: "^order\\s+#?\\d+$" }),
        "order #123",
      ),
    ).toBe(true);
    expect(
      matchAutoReplyRule(rule({ matchType: "regex", keyword: "a.b" }), "axb"),
    ).toBe(true);
  });

  it("pola rusak ditolak saat validasi; saat mencocok tidak cocok dan tidak melempar", () => {
    expect(
      validateAutoReplyInput({ keyword: "([", matchType: "regex", reply: "x" }),
    ).toBe("Pola regex tidak valid.");
    expect(
      matchAutoReplyRule(
        rule({ matchType: "regex", keyword: "([" }),
        "apa pun",
      ),
    ).toBe(false);
  });
});
