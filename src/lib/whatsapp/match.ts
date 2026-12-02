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
/**
 * Batas panjang teks masuk yang diuji terhadap pola regex, dihitung dari awal
 * teks. Bersama mesin linear-time (bagian "Regex aman" di bawah) ini membatasi
 * biaya satu evaluasi: O(batas ini x ukuran pola), berapa pun polanya.
 * ponytail: teks setelah batas ini tidak dilihat pola berjangkar `$`; mesin
 * linear membuat batas ini murah dinaikkan, atau uji potongan akhir juga
 * bila ada aturan yang membutuhkannya.
 */
export const MAX_REGEX_INPUT_LENGTH = 500;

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
      // Hanya KOMPILASI untuk cek sintaks oleh mesin bawaan; hasilnya dibuang
      // dan tidak pernah dijalankan terhadap teks masuk. ReDoS ditangani dua
      // lapis: validateRegexSafety menolak pola berisiko saat disimpan, dan
      // matchAutoReplyRule memakai mesin linear-time atas teks yang dipotong
      // MAX_REGEX_INPUT_LENGTH karakter (bagian "Regex aman" di bawah).
      // react-doctor-disable-next-line react-doctor/no-unescaped-dynamic-string-in-regexp -- jenis "regex": kata kunci ADALAH pola yang ditulis admin, bukan teks harfiah; escape akan mematikan fitur. Hanya cek sintaks: pola tidak dijalankan mesin bawaan (lihat catatan ReDoS di atas)
      new RegExp(keyword.trim(), "i");
    } catch {
      return "Pola regex tidak valid.";
    }
    return validateRegexSafety(keyword.trim());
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
      return testRegex(rule.keyword, incomingText);
  }
}

/**
 * Jenis `regex`: pola admin dijalankan mesin linear-time sendiri, bukan
 * RegExp bawaan, atas teks yang dipotong MAX_REGEX_INPUT_LENGTH karakter.
 * Pola rusak, tidak aman, atau tidak didukung — termasuk baris lama di DB
 * yang ditulis sebelum validasi keamanan ada — tidak pernah cocok dan tidak
 * melempar (fail-closed): evaluasi socket tidak boleh crash maupun memblokir
 * event loop (ReDoS).
 */
function testRegex(keyword: string, incomingText: string): boolean {
  const test = compileRegexMatcher(keyword.trim());
  return (
    test !== null && test(incomingText.trim().slice(0, MAX_REGEX_INPUT_LENGTH))
  );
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
    .sort((a, b) => a.rule.priority - b.rule.priority || a.index - b.index);
  for (const { rule } of active) {
    if (matchAutoReplyRule(rule, incomingText)) return rule;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Regex aman: validasi statis + mesin cocok linear-time.
//
// Pola regex ditulis admin dan dijalankan terhadap teks dari pengirim WhatsApp
// apa pun, sinkron di event loop proses socket. Mesin backtracking bawaan JS
// bisa memakai waktu eksponensial pada pola yang sah (`(a+)+$`, `a?a?…b`) dan
// detik sampai menit pada pola polinomial (`a*a*b` = 3,8 detik pada 500
// karakter di Node 22) — ReDoS, PR #25 match.ts:67. Dua lapis penanganan:
//  1. validateRegexSafety (dipakai validateAutoReplyInput): menolak pola
//     berisiko saat disimpan, dengan pesan yang jelas.
//  2. compileRegexMatcher (dipakai matchAutoReplyRule): pola yang lolos
//     TIDAK dijalankan mesin bawaan, melainkan disimulasikan sebagai NFA
//     Thompson — linear terhadap panjang teks, apa pun strukturnya. Lapis ini
//     yang memberi jaminan; aturan statis saja tidak cukup (mis. `a?a?a?…b`
//     lolos semua aturan di atas tapi tetap eksponensial).
// Sintaks yang tidak didukung mesin ini ditolak (fail-closed). Semantik:
// RegExp tanpa flag `u`, dengan flag `i`, hasil boolean saja.
// ---------------------------------------------------------------------------

const MAX_REPEAT_BOUND = 50;
const MAX_GROUP_DEPTH = 5;
/** Batas ukuran NFA setelah `{m,n}` dibentangkan; membatasi biaya evaluasi. */
const MAX_REGEX_STATES = 2000;

const UNSAFE = "Pola regex tidak aman";
const NESTED_REASON = "kuantifier bersarang (mis. (a+)+, (a+b)*) rawan ReDoS";
const ALT_REASON =
  "alternasi di dalam grup berkuantifier (mis. (a|aa)+) rawan ReDoS";

type BaseSet = "d" | "w" | "s";
type ClassItem =
  | { kind: "char"; c: number }
  | { kind: "range"; lo: number; hi: number }
  | { kind: "set"; set: BaseSet; neg: boolean };
type Assertion = "^" | "$" | "b" | "B";
type Pattern =
  | { kind: "char"; c: number }
  | { kind: "class"; neg: boolean; items: ClassItem[] }
  | { kind: "assert"; a: Assertion }
  | { kind: "cat"; parts: Pattern[] }
  | { kind: "alt"; parts: Pattern[] }
  | { kind: "rep"; node: Pattern; min: number; max: number };
/** Hasil escape: unit kode, escape set, atau assertion batas kata. */
type Escape = number | BaseSet | "D" | "W" | "S" | "b" | "B";

class UnsafeRegexError extends Error {}

const BRACE = /^\{(\d+)(,(\d*))?\}/;
const HEX = { x: /^[0-9a-f]{2}$/, u: /^[0-9a-f]{4}$/ };

function contains(node: Pattern, kind: Pattern["kind"]): boolean {
  return (
    node.kind === kind ||
    ("parts" in node && node.parts.some((part) => contains(part, kind))) ||
    ("node" in node && contains(node.node, kind))
  );
}

/** Parser pola regex; melempar UnsafeRegexError bila tak aman/tak didukung. */
function parseRegex(src: string): Pattern {
  // Deklarasi fungsi dengan `never` eksplisit: TypeScript tahu aliran berhenti
  // di sini, jadi tipe menyempit setelah pemanggilan `fail(...)`.
  function fail(reason: string): never {
    throw new UnsafeRegexError(`${UNSAFE}: ${reason}.`);
  }
  let i = 0;
  let depth = 0;

  /** Karakter setelah `\`. Di dalam class `\b` = backspace, `\B` = "B". */
  const escape = (inClass: boolean): Escape => {
    const ch = src[i++];
    if (ch === undefined) fail("diakhiri garis miring terbalik");
    if ((ch >= "1" && ch <= "9") || (ch === "k" && src[i] === "<")) {
      fail("backreference (\\1, \\k<nama>) tidak diizinkan");
    }
    switch (ch) {
      case "f":
        return 12;
      case "n":
        return 10;
      case "r":
        return 13;
      case "t":
        return 9;
      case "v":
        return 11;
      case "b":
        return inClass ? 8 : "b";
      case "B":
        return inClass ? 66 : "B";
      case "x":
      case "u": {
        const hex = src.slice(i, i + (ch === "x" ? 2 : 4));
        if (!HEX[ch].test(hex)) {
          fail(
            `escape \\${ch} tanpa digit heksadesimal lengkap tidak didukung`,
          );
        }
        i += hex.length;
        return parseInt(hex, 16);
      }
      case "0":
        if (src[i] >= "0" && src[i] <= "9") {
          fail("escape oktal tidak didukung");
        }
        return 0;
      case "c":
        fail("escape \\c tidak didukung");
      case "d":
      case "D":
      case "w":
      case "W":
      case "s":
      case "S":
        return ch;
      default:
        return ch.charCodeAt(0); // identity escape: karakter itu sendiri
    }
  };

  const charClass = (): Pattern => {
    const items: ClassItem[] = [];
    const neg = src[i] === "^";
    if (neg) i++;
    for (;;) {
      const ch = src[i];
      if (ch === undefined) fail("character class tidak ditutup");
      i++;
      if (ch === "]") break;
      const lo: Escape = ch === "\\" ? escape(true) : ch.charCodeAt(0);
      if (typeof lo !== "number") {
        const base = lo.toLowerCase();
        items.push({ kind: "set", set: base as BaseSet, neg: base !== lo });
        continue;
      }
      // Rentang `x-y`: kedua ujung wajib satu unit kode.
      if (src[i] === "-" && src[i + 1] !== undefined && src[i + 1] !== "]") {
        i++;
        const h = src[i++];
        const hi: Escape = h === "\\" ? escape(true) : h.charCodeAt(0);
        if (typeof hi !== "number") {
          fail("escape set sebagai ujung rentang tidak didukung");
        }
        if (hi < lo) fail("rentang karakter tidak urut");
        items.push({ kind: "range", lo, hi });
      } else {
        items.push({ kind: "char", c: lo });
      }
    }
    return { kind: "class", neg, items };
  };

  /** Kuantifier tepat setelah `atom` (bila ada), setelah pemeriksaan keamanan. */
  const quantify = (atom: Pattern): Pattern => {
    const ch = src[i];
    let min: number;
    let max: number;
    let width = 1;
    if (ch === "*") {
      min = 0;
      max = Infinity;
    } else if (ch === "+") {
      min = 1;
      max = Infinity;
    } else if (ch === "?") {
      min = 0;
      max = 1;
    } else if (ch === "{") {
      const m = BRACE.exec(src.slice(i));
      if (!m) return atom; // `{` harfiah
      min = Number(m[1]);
      max = m[2] === undefined ? min : m[3] === "" ? Infinity : Number(m[3]);
      width = m[0].length;
    } else {
      return atom;
    }
    i += width;
    if (src[i] === "?") i++; // lazy: hasil boolean sama
    if (atom.kind === "assert" || atom.kind === "rep") {
      fail("kuantifier menempel pada kuantifier/assertion");
    }
    if (
      min > MAX_REPEAT_BOUND ||
      (Number.isFinite(max) && max > MAX_REPEAT_BOUND)
    ) {
      fail(`batas pengulangan maksimal ${MAX_REPEAT_BOUND}`);
    }
    if (atom.kind === "cat" || atom.kind === "alt") {
      // Grup berkuantifier: isinya wajib polos. Kuantifier atau alternasi di
      // kedalaman mana pun di dalamnya membuat satu teks bisa cocok lewat
      // banyak jalur — backtracking meledak (mis. (a+)+, ((a+)b)+, (a|aa)+).
      if (contains(atom, "rep")) fail(NESTED_REASON);
      if (contains(atom, "alt")) fail(ALT_REASON);
    }
    return min === 1 && max === 1
      ? atom
      : { kind: "rep", node: atom, min, max };
  };

  const alternative = (): Pattern => {
    const parts: Pattern[] = [];
    for (;;) {
      const ch = src[i];
      if (ch === undefined || ch === ")" || ch === "|") break;
      i++;
      let atom: Pattern;
      if (ch === "(") {
        if (src[i] === "?") {
          const kind = src[i + 1];
          if (
            kind === "=" ||
            kind === "!" ||
            (kind === "<" && (src[i + 2] === "=" || src[i + 2] === "!"))
          ) {
            fail("lookaround ((?= (?! (?<= (?<!) tidak diizinkan");
          }
          if (kind === ":") {
            i += 2;
          } else if (kind === "<") {
            const end = src.indexOf(">", i);
            if (end < 0) fail("sintaks grup (?...) tidak didukung");
            i = end + 1;
          } else {
            fail("sintaks grup (?...) tidak didukung");
          }
        }
        if (++depth > MAX_GROUP_DEPTH) {
          fail(`kedalaman grup maksimal ${MAX_GROUP_DEPTH}`);
        }
        const branches = [alternative()];
        while (src[i] === "|") {
          i++;
          branches.push(alternative());
        }
        depth--;
        if (src[i] !== ")") fail("kurung tidak berpasangan");
        i++;
        atom =
          branches.length === 1
            ? branches[0]
            : { kind: "alt", parts: branches };
      } else if (ch === "[") {
        atom = charClass();
      } else if (ch === "\\") {
        const e = escape(false);
        atom =
          typeof e === "number"
            ? { kind: "char", c: e }
            : e === "b" || e === "B"
              ? { kind: "assert", a: e }
              : {
                  kind: "class",
                  neg: e !== e.toLowerCase(),
                  items: [
                    {
                      kind: "set",
                      set: e.toLowerCase() as BaseSet,
                      neg: false,
                    },
                  ],
                };
      } else if (ch === "^" || ch === "$") {
        atom = { kind: "assert", a: ch };
      } else if (ch === ".") {
        atom = DOT;
      } else if (ch === "*" || ch === "+" || ch === "?") {
        fail("kuantifier tanpa atom");
      } else if (ch === "{" && BRACE.test(src.slice(i))) {
        fail("kuantifier tanpa atom");
      } else {
        atom = { kind: "char", c: ch.charCodeAt(0) };
      }
      parts.push(quantify(atom));
    }
    return { kind: "cat", parts };
  };

  const branches = [alternative()];
  while (src[i] === "|") {
    i++;
    branches.push(alternative());
  }
  if (i !== src.length) fail("kurung tidak berpasangan");
  return branches.length === 1
    ? branches[0]!
    : { kind: "alt", parts: branches };
}

/** `.` — karakter apa pun kecuali pemutus baris. */
const DOT: Pattern = {
  kind: "class",
  neg: true,
  items: [
    { kind: "char", c: 10 },
    { kind: "char", c: 13 },
    { kind: "char", c: 0x2028 },
    { kind: "char", c: 0x2029 },
  ],
};

const SET_TEST: Record<BaseSet, (c: number) => boolean> = {
  d: (c) => c >= 48 && c <= 57,
  // ASCII saja: tanpa flag `u`, `\w` tidak memuat karakter non-ASCII.
  w: (c) =>
    c === 95 ||
    (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122),
  s: (c) =>
    c === 32 ||
    (c >= 9 && c <= 13) ||
    c === 160 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000 ||
    c === 0xfeff,
};

const CANON = new Map<number, number>();
/**
 * Pelipatan huruf untuk flag `i` tanpa `u` (Canonicalize di spec): huruf
 * besar sederhana; karakter non-ASCII yang huruf besarnya ASCII tidak dilipat.
 */
function canon(c: number): number {
  let u = CANON.get(c);
  if (u === undefined) {
    const upper = String.fromCharCode(c).toUpperCase();
    u = upper.length === 1 ? upper.charCodeAt(0) : c;
    if (c >= 128 && u < 128) u = c;
    CANON.set(c, u);
  }
  return u;
}

/** Apakah unit kode `ch` cocok dengan atom karakter `m` (huruf besar/kecil diabaikan). */
function matches(m: Pattern, ch: number): boolean {
  if (m.kind === "char") return ch === m.c || canon(ch) === canon(m.c);
  if (m.kind !== "class") return false;
  const x = canon(ch);
  // Di mesin bawaan tanpa `u`, keanggotaan dicek apa adanya lalu secara
  // pelipatan huruf; keduanya menentukan hasil sebelum negasi class.
  const hit = (fold: boolean): boolean => {
    for (const it of m.items) {
      if (it.kind === "set") {
        if (!fold && SET_TEST[it.set](ch) !== it.neg) return true;
      } else if (it.kind === "char") {
        if (fold ? canon(it.c) === x : it.c === ch) return true;
      } else if (
        fold
          ? canon(it.lo) <= x && x <= canon(it.hi)
          : it.lo <= ch && ch <= it.hi
      ) {
        return true;
      }
    }
    return false;
  };
  const inside = hit(false) || hit(true);
  return m.neg ? !inside : inside;
}

/**
 * Bangun penguji linear-time untuk `pattern` (case-insensitive, pencarian
 * tidak berjangkar). Melempar UnsafeRegexError bila pola tidak aman atau
 * tidak didukung. NFA Thompson disimulasikan dengan himpunan state per posisi
 * teks, jadi tidak ada backtracking sama sekali.
 */
function buildRegexMatcher(pattern: string): (text: string) => boolean {
  const root = parseRegex(pattern);
  const eps: number[][] = [];
  const gates: Array<Array<{ to: number; a: Assertion }>> = [];
  const moves: Array<Array<{ to: number; m: Pattern }>> = [];
  const state = (): number => {
    if (eps.length >= MAX_REGEX_STATES) {
      throw new UnsafeRegexError(
        `${UNSAFE}: pola terlalu besar setelah pengulangan dibentangkan.`,
      );
    }
    eps.push([]);
    gates.push([]);
    moves.push([]);
    return eps.length - 1;
  };
  /** Fragmen `node` yang semua keluarnya menuju `next`; kembalikan masukannya. */
  const emit = (node: Pattern, next: number): number => {
    switch (node.kind) {
      case "cat":
        for (let k = node.parts.length - 1; k >= 0; k--) {
          next = emit(node.parts[k], next);
        }
        return next;
      case "alt": {
        const s = state();
        for (const part of node.parts) eps[s].push(emit(part, next));
        return s;
      }
      case "rep": {
        // {m,n}: n salinan, salinan setelah ke-m boleh dilewati.
        // {m,}: m salinan wajib lalu satu salinan yang berulang (boleh
        // dilewati) — `a+` = `aa*`, jadi m + 1 salinan.
        const looped = node.max === Infinity;
        const copies = looped ? node.min + 1 : node.max;
        for (let k = copies - 1; k >= 0; k--) {
          if (looped && k === copies - 1) {
            const loop = state();
            eps[loop].push(emit(node.node, loop), next);
            next = loop;
          } else {
            const entry = emit(node.node, next);
            if (k >= node.min) {
              const skip = state();
              eps[skip].push(entry, next);
              next = skip;
            } else {
              next = entry;
            }
          }
        }
        return next;
      }
      case "char":
      case "class": {
        const s = state();
        moves[s].push({ to: next, m: node });
        return s;
      }
      case "assert": {
        const s = state();
        gates[s].push({ to: next, a: node.a });
        return s;
      }
    }
  };

  const accept = state(); // state 0: tidak punya keluaran
  const start = emit(root, accept);
  const words = (eps.length + 31) >>> 5;
  let cur = new Uint32Array(words);
  let nxt = new Uint32Array(words);
  const stack: number[] = [];
  const marked = (s: Uint32Array, id: number): boolean =>
    ((s[id >>> 5] >>> (id & 31)) & 1) === 1;
  const mark = (s: Uint32Array, id: number): void => {
    s[id >>> 5] |= 1 << (id & 31);
  };
  const isWord = (text: string, q: number): boolean =>
    q >= 0 && q < text.length && SET_TEST.w(text.charCodeAt(q));
  const gateHolds = (a: Assertion, text: string, p: number): boolean => {
    if (a === "^") return p === 0;
    if (a === "$") return p === text.length;
    const edge = isWord(text, p - 1) !== isWord(text, p);
    return a === "b" ? edge : !edge;
  };

  return (text: string): boolean => {
    cur.fill(0);
    mark(cur, start);
    for (let p = 0; ; p++) {
      // Tutup epsilon: state yang bertanda menyebar lewat eps dan gerbang
      // assertion yang benar di posisi p. Tiap state diproses sekali.
      for (let w = 0; w < words; w++) {
        let bits = cur[w];
        while (bits !== 0) {
          const b = 31 - Math.clz32(bits);
          bits &= ~(1 << b);
          stack.push((w << 5) + b);
        }
      }
      while (stack.length > 0) {
        const s = stack.pop()!;
        for (const t of eps[s]) {
          if (!marked(cur, t)) {
            mark(cur, t);
            stack.push(t);
          }
        }
        for (const g of gates[s]) {
          if (!marked(cur, g.to) && gateHolds(g.a, text, p)) {
            mark(cur, g.to);
            stack.push(g.to);
          }
        }
      }
      if (marked(cur, accept)) return true;
      if (p === text.length) return false;
      // Maju satu unit kode; state awal ditambahkan lagi (tanpa jangkar).
      const ch = text.charCodeAt(p);
      nxt.fill(0);
      for (let w = 0; w < words; w++) {
        let bits = cur[w];
        while (bits !== 0) {
          const b = 31 - Math.clz32(bits);
          bits &= ~(1 << b);
          for (const mv of moves[(w << 5) + b]) {
            if (matches(mv.m, ch)) mark(nxt, mv.to);
          }
        }
      }
      mark(nxt, start);
      const swap = cur;
      cur = nxt;
      nxt = swap;
    }
  };
}

/**
 * Penguji linear-time untuk pola, atau null bila pola tidak aman/tidak
 * didukung (tidak pernah melempar). Jalur cocok memakai ini, bukan mesin
 * bawaan: baris lama di DB yang tidak lolos validasi tetap tidak cocok.
 */
function compileRegexMatcher(
  pattern: string,
): ((text: string) => boolean) | null {
  try {
    return buildRegexMatcher(pattern);
  } catch (e) {
    if (e instanceof UnsafeRegexError) return null;
    throw e;
  }
}

/**
 * Validasi keamanan pola regex: kembalikan pesan error Indonesia bila pola
 * rawan ReDoS atau tidak didukung mesin cocok, null bila aman. Murni, tidak
 * melempar. Ditegakkan validateAutoReplyInput saat aturan disimpan.
 */
export function validateRegexSafety(pattern: string): string | null {
  try {
    buildRegexMatcher(pattern);
    return null;
  } catch (e) {
    if (e instanceof UnsafeRegexError) return e.message;
    throw e;
  }
}
