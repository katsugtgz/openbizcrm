import { getNavCommands } from "@/lib/nav-manifest";

/**
 * Model + filter murni command palette (SPEC #40) — nol impor server.
 * Tanpa dep cmdk (package.json tak tersentuh): dialog + filter hand-rolled.
 */

export interface PaletteItem {
  /** Kunci stabil: `${group}:${id}`. */
  id: string;
  group: PaletteGroup;
  title: string;
  subtitle?: string;
  href: string;
}

export type PaletteGroup =
  "Navigasi" | "Karyawan" | "Kontak" | "Perusahaan" | "Deal" | "Proyek";

export const PALETTE_GROUP_ORDER: PaletteGroup[] = [
  "Navigasi",
  "Karyawan",
  "Kontak",
  "Perusahaan",
  "Deal",
  "Proyek",
];

/** Indeks navigasi statis — diturunkan langsung dari nav-manifest. */
export const NAV_COMMANDS: PaletteItem[] = getNavCommands();

/** Batas hasil per grup record (navigasi selalu penuh, pendek). */
export const PALETTE_GROUP_LIMIT = 5;
/** Batas total hasil yang di-render (jaga panel tetap ringkas). */
export const PALETTE_TOTAL_LIMIT = 30;

export function normalizePaletteQuery(query: string): string {
  return query.trim().toLowerCase();
}

export function matchPaletteItem(item: PaletteItem, query: string): boolean {
  const q = normalizePaletteQuery(query);
  if (!q) return true;
  const haystack = `${item.title} ${item.subtitle ?? ""}`.toLowerCase();
  // Semua kata kunci harus muncul (AND longgar, urutan bebas).
  return q.split(/\s+/).every((word) => haystack.includes(word));
}

/**
 * Filter record per grup sesuai urutan kanonik PALETTE_GROUP_ORDER dan
 * batasi tiap grup maksimal PALETTE_GROUP_LIMIT.
 */
export function filterRecordsByGroup(
  records: PaletteItem[],
  query: string,
): PaletteItem[] {
  const recordHits: PaletteItem[] = [];
  for (const group of PALETTE_GROUP_ORDER) {
    if (group === "Navigasi") continue;
    const hits = records.filter(
      (item) => item.group === group && matchPaletteItem(item, query),
    );
    recordHits.push(...hits.slice(0, PALETTE_GROUP_LIMIT));
  }
  return recordHits;
}

/**
 * Filter + urut grup + cap: navigasi didahulukan (diambil dulu sampai
 * habis), lalu record per grup maksimal 5, total maksimal 30.
 */
export function filterPalette(
  nav: PaletteItem[],
  records: PaletteItem[],
  query: string,
): PaletteItem[] {
  const navHits = nav.filter((item) => matchPaletteItem(item, query));
  const recordHits = filterRecordsByGroup(records, query);
  return [...navHits, ...recordHits].slice(0, PALETTE_TOTAL_LIMIT);
}

/**
 * Gabungkan hasil navigasi terfilter dengan record yang sudah difilter dan
 * dikelompokkan di server tanpa memfilter ulang record.
 */
export function combinePaletteResults(
  nav: PaletteItem[],
  prefilteredRecords: PaletteItem[],
  query: string,
): PaletteItem[] {
  const navHits = nav.filter((item) => matchPaletteItem(item, query));
  return [...navHits, ...prefilteredRecords].slice(0, PALETTE_TOTAL_LIMIT);
}
