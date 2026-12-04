/**
 * Mesin cocok auto-reply WhatsApp — MURNI (tanpa DB/IO). CRUD + evaluasi DB
 * ada di ./auto-reply.ts.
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
 * Limit on the length of incoming text tested against a regex pattern,
 * counted from the start of the text. Together with the linear-time engine
 * (the "Safe regex" section below) this caps the cost of one evaluation:
 * O(this limit x pattern size), whatever the pattern.
 * ponytail: text after this limit is not seen by `$`-anchored patterns; the
 * linear engine makes this limit cheap to raise, or also test the tail slice
 * if some rule needs it.
 */
export const MAX_REGEX_INPUT_LENGTH = 500;
/** Batas entri cache NFA regex (LRU) agar memori tetap terbatas. */
export const MAX_REGEX_CACHE_SIZE = 256;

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
      // COMPILE ONLY for a syntax check by the native engine; the result is
      // discarded and never run against incoming text. ReDoS is handled in
      // two layers: validateRegexSafety rejects risky patterns on save, and
      // matchAutoReplyRule uses the linear-time engine on text truncated to
      // MAX_REGEX_INPUT_LENGTH characters (the "Safe regex" section below).
      // react-doctor-disable-next-line react-doctor/no-unescaped-dynamic-string-in-regexp -- match type "regex": the keyword IS the pattern written by the admin, not literal text; escaping it would kill the feature. Syntax check only: the pattern is not run by the native engine (see the ReDoS note above)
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
 * Match type `regex`: the admin pattern is run by our own linear-time
 * engine, not the native RegExp, on text truncated to MAX_REGEX_INPUT_LENGTH
 * characters. A broken, unsafe, or unsupported pattern never matches and
 * never throws (fail-closed). This includes old DB rows written before the
 * safety validation existed. Socket evaluation must not crash or block the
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
// Safe regex: static validation + linear-time matching engine.
//
// Regex patterns are written by the admin and run against text from any
// WhatsApp sender, synchronously on the event loop of the socket process.
// The native JS backtracking engine can take exponential time on valid
// patterns (`(a+)+$`, `a?a?…b`) and seconds to minutes on polynomial ones
// (`a*a*b` = 3.8 seconds on 500 characters in Node 22). This is ReDoS, PR #25
// match.ts:67. Two layers of handling:
//  1. validateRegexSafety (used by validateAutoReplyInput): rejects risky
//     patterns on save, with a clear message.
//  2. compileRegexMatcher (used by matchAutoReplyRule): a pattern that
//     passes is NOT run by the native engine but simulated as a Thompson
//     NFA, linear in the text length whatever its structure. This layer
//     gives the guarantee; the static rules alone are not enough (e.g.
//     `a?a?a?…b` passes every rule above but stays exponential).
// Syntax this engine does not support is rejected (fail-closed). Semantics:
// RegExp without the `u` flag, with the `i` flag, boolean result only.
// ---------------------------------------------------------------------------

const MAX_REPEAT_BOUND = 50;
const MAX_GROUP_DEPTH = 5;
/** NFA size limit after `{m,n}` is expanded; caps the evaluation cost. */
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
/** Escape result: a code unit, a set escape, or a word-boundary assertion. */
type Escape = number | BaseSet | "D" | "W" | "S" | "b" | "B";

class UnsafeRegexError extends Error {}

const BRACE = /^\{(\d+)(,(\d*))?\}/;
const HEX = { x: /^[0-9a-fA-F]{2}$/, u: /^[0-9a-fA-F]{4}$/ };

function contains(node: Pattern, kind: Pattern["kind"]): boolean {
  return (
    node.kind === kind ||
    ("parts" in node && node.parts.some((part) => contains(part, kind))) ||
    ("node" in node && contains(node.node, kind))
  );
}

/** Regex pattern parser; throws UnsafeRegexError when unsafe or unsupported. */
function parseRegex(src: string): Pattern {
  // Function declaration with an explicit `never` return type: TypeScript
  // knows the flow stops here, so types narrow after a `fail(...)` call.
  function fail(reason: string): never {
    throw new UnsafeRegexError(`${UNSAFE}: ${reason}.`);
  }
  let i = 0;
  let depth = 0;

  /** The character after `\`. Inside a class `\b` = backspace, `\B` = "B". */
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
        return ch.charCodeAt(0); // identity escape: the character itself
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
      // Range `x-y`: both ends must be a single code unit.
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

  /** The quantifier right after `atom` (if any), after the safety checks. */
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
      if (!m) return atom; // literal `{`
      min = Number(m[1]);
      max = m[2] === undefined ? min : m[3] === "" ? Infinity : Number(m[3]);
      // `a{5,2}` is a SyntaxError natively; it must not degrade to `a{2}`.
      if (max < min) fail("batas pengulangan tidak urut");
      width = m[0].length;
    } else {
      return atom;
    }
    i += width;
    if (src[i] === "?") i++; // lazy: same boolean result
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
      // Quantified group: its contents must be plain. A quantifier or
      // alternation at any depth inside it lets one text match through many
      // paths, so backtracking explodes (e.g. (a+)+, ((a+)b)+, (a|aa)+).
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

/** `.` matches any character except a line terminator. */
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
  // ASCII only: without the `u` flag, `\w` contains no non-ASCII characters.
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
 * Case folding for the `i` flag without `u` (Canonicalize in the spec):
 * simple uppercase; non-ASCII characters whose uppercase is ASCII are not
 * folded.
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

/**
 * Inverse of `canon`: the other code units whose canonical form is `x`, used
 * for case folding inside a class range. Built once over every code unit (the
 * engine runs without `u`) on first use. Only classes with more than one
 * member are stored, so a missing entry means `x` folds to nothing else.
 */
const PEERS = new Map<number, number[]>();
const NONE: number[] = [];
let peersBuilt = false;
function peers(x: number): number[] {
  if (!peersBuilt) {
    for (let d = 0; d <= 0xffff; d++) {
      const u = canon(d);
      if (u === d) continue;
      const list = PEERS.get(u);
      if (list) list.push(d);
      else PEERS.set(u, [d]);
    }
    peersBuilt = true;
  }
  return PEERS.get(x) ?? NONE;
}

/** Whether code unit `ch` matches the character atom `m` (case-insensitive). */
function matches(m: Pattern, ch: number): boolean {
  if (m.kind === "char") return ch === m.c || canon(ch) === canon(m.c);
  if (m.kind !== "class") return false;
  const x = canon(ch);
  const xs = peers(x);
  // In the native engine without `u`, membership is checked as-is and then
  // by case folding; both decide the result before the class is negated.
  // Folding compares `ch` with every code unit of a range through their
  // canonical forms. Folding only the endpoints empties `[Z-a]`, which `/i`
  // still matches with "A" or "z"; testing only the lowercase form of `ch`
  // lets the Kelvin sign into `[a-z]` and drops "σ" from `[α-ς]`.
  const hit = (fold: boolean): boolean => {
    for (const it of m.items) {
      if (it.kind === "set") {
        if (!fold && SET_TEST[it.set](ch) !== it.neg) return true;
      } else if (it.kind === "char") {
        if (fold ? canon(it.c) === x : it.c === ch) return true;
      } else if (fold) {
        if (it.lo <= x && x <= it.hi) return true;
        for (const d of xs) if (it.lo <= d && d <= it.hi) return true;
      } else if (it.lo <= ch && ch <= it.hi) {
        return true;
      }
    }
    return false;
  };
  const inside = hit(false) || hit(true);
  return m.neg ? !inside : inside;
}

/**
 * Build a linear-time tester for `pattern` (case-insensitive, unanchored
 * search). Throws UnsafeRegexError when the pattern is unsafe or unsupported.
 * A Thompson NFA is simulated with a set of states per text position, so
 * there is no backtracking at all.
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
  /** Fragment of `node` with all exits leading to `next`; returns its entry. */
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
        // {m,n}: n copies, copies after the m-th may be skipped.
        // {m,}: m mandatory copies then one looping copy (which may be
        // skipped): `a+` = `aa*`, so m + 1 copies.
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

  const accept = state(); // state 0: has no exits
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
    stack.length = 0;
    mark(cur, start);
    for (let p = 0; ; p++) {
      // Epsilon closure: marked states spread through eps and through
      // assertion gates that hold at position p. Each state is processed once.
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
      // Advance one code unit; the start state is added again (unanchored).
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

const REGEX_CACHE = new Map<string, ((text: string) => boolean) | null>();

/**
 * Linear-time tester for the pattern, or null when the pattern is unsafe or
 * unsupported (never throws), backed by a bounded LRU cache. The match path
 * uses this, not the native engine: old DB rows that fail validation still
 * never match.
 */
export function compileRegexMatcher(
  pattern: string,
): ((text: string) => boolean) | null {
  if (REGEX_CACHE.has(pattern)) {
    const cached = REGEX_CACHE.get(pattern)!;
    REGEX_CACHE.delete(pattern);
    REGEX_CACHE.set(pattern, cached);
    return cached;
  }
  let matcher: ((text: string) => boolean) | null;
  try {
    matcher = buildRegexMatcher(pattern);
  } catch (e) {
    if (e instanceof UnsafeRegexError) matcher = null;
    else throw e;
  }
  if (REGEX_CACHE.size >= MAX_REGEX_CACHE_SIZE) {
    const oldest = REGEX_CACHE.keys().next().value;
    if (oldest !== undefined) REGEX_CACHE.delete(oldest);
  }
  REGEX_CACHE.set(pattern, matcher);
  return matcher;
}

/**
 * Regex pattern safety validation: returns an Indonesian error message when
 * the pattern is prone to ReDoS or unsupported by the matching engine, null
 * when safe. Pure, never throws. Enforced by validateAutoReplyInput when a
 * rule is saved.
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
