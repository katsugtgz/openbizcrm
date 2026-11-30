/**
 * Mesin cocok auto-reply WhatsApp — MURNI (tanpa DB/IO), pasangan dari
 * session-state.ts. CRUD + evaluasi DB ada di ./auto-reply.ts.
 *
 * Aturan evaluasi (findAutoReplyMatch): hanya aturan aktif, diurutkan
 * priority menaik (stabil), cocok pertama menang, kembalikan reply-nya.
 */
export type AutoReplyMatchType = "exact" | "contains" | "prefix" | "regex";

/** Batas input aturan (ditegakkan validateAutoReplyInput + service CRUD). */
export const MAX_AUTO_REPLY_KEYWORD_LENGTH = 200;
export const MAX_AUTO_REPLY_REPLY_LENGTH = 2000;
/** Batas aturan per org (ditegakkan createAutoReplyRule). */
export const MAX_AUTO_REPLY_RULES = 100;

export interface AutoReplyRuleLike {
  keyword: string;
  matchType: AutoReplyMatchType;
  reply: string;
  priority: number;
  isActive: boolean;
}

/**
 * Validasi input aturan; kembalikan pesan error Indonesia atau null bila sah.
 * Regex tidak valid ditolak di sini (di mesin cocok, regex rusak TIDAK
 * pernah cocok — fail-closed, tidak pernah melempar).
 */
export function validateAutoReplyInput(input: {
  keyword: unknown;
  matchType: unknown;
  reply: unknown;
  priority?: unknown;
}): string | null {
  const { keyword, matchType, reply, priority } = input;
  if (typeof keyword !== "string" || !keyword.trim()) {
    return "Kata kunci wajib diisi.";
  }
  if (keyword.trim().length > MAX_AUTO_REPLY_KEYWORD_LENGTH) {
    return `Kata kunci maksimal ${MAX_AUTO_REPLY_KEYWORD_LENGTH} karakter.`;
  }
  if (
    matchType !== "exact" &&
    matchType !== "contains" &&
    matchType !== "prefix" &&
    matchType !== "regex"
  ) {
    return "Jenis cocok tidak dikenal (exact/contains/prefix/regex).";
  }
  if (typeof reply !== "string" || !reply.trim()) {
    return "Isi balasan wajib diisi.";
  }
  if (reply.trim().length > MAX_AUTO_REPLY_REPLY_LENGTH) {
    return `Isi balasan maksimal ${MAX_AUTO_REPLY_REPLY_LENGTH} karakter.`;
  }
  if (
    priority !== undefined &&
    (typeof priority !== "number" ||
      !Number.isInteger(priority) ||
      priority < 0)
  ) {
    return "Prioritas harus bilangan bulat >= 0.";
  }
  if (matchType === "regex") {
    try {
      // Kompilasi saja — validasi, bukan eksekusi.
      // react-doctor-disable-next-line react-doctor/no-unescaped-dynamic-string-in-regexp -- jenis "regex": kata kunci ADALAH pola yang ditulis admin, bukan teks harfiah; escape akan mematikan fitur
      new RegExp(keyword.trim(), "i");
    } catch {
      return "Pola regex tidak valid.";
    }
  }
  return null;
}

/** Uji satu aturan terhadap teks masuk (case-insensitive, trim). */
export function matchAutoReplyRule(
  rule: Pick<AutoReplyRuleLike, "keyword" | "matchType">,
  incomingText: string,
): boolean {
  const text = incomingText.trim().toLowerCase();
  if (!text) return false;
  const keyword = rule.keyword.trim().toLowerCase();
  if (!keyword) return false;
  switch (rule.matchType) {
    case "exact":
      return text === keyword;
    case "contains":
      return text.includes(keyword);
    case "prefix":
      return text.startsWith(keyword);
    case "regex":
      try {
        return new RegExp(rule.keyword.trim(), "i").test(incomingText.trim());
      } catch {
        // Regex rusak (mis. ditulis sebelum validasi ada): tidak cocok,
        // tidak melempar — evaluasi socket tidak boleh crash.
        return false;
      }
  }
}

/**
 * Cari balasan pertama yang cocok. Urutan stabil: priority menaik, lalu
 * urutan array (dibuat duluan menang bila prioritas sama).
 */
export function findAutoReplyMatch<T extends AutoReplyRuleLike>(
  rules: T[],
  incomingText: string,
): T | null {
  const active = rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule.isActive)
    .sort(
      (a, b) =>
        a.rule.priority - b.rule.priority || a.index - b.index,
    );
  for (const { rule } of active) {
    if (matchAutoReplyRule(rule, incomingText)) return rule;
  }
  return null;
}
