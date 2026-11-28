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

/**
 * Indeks navigasi statis — cermin NAV_ITEMS app-shell (tanpa "Pengaturan"
 * yang href-nya "#" mati). Diubah manual saat menu berubah.
 */
export const NAV_COMMANDS: PaletteItem[] = [
  {
    id: "Navigasi:/dashboard",
    group: "Navigasi",
    title: "Dashboard",
    href: "/dashboard",
  },
  {
    id: "Navigasi:/karyawan",
    group: "Navigasi",
    title: "Karyawan",
    href: "/karyawan",
  },
  {
    id: "Navigasi:/penalti",
    group: "Navigasi",
    title: "Poin Penalti",
    subtitle: "HRM",
    href: "/penalti",
  },
  {
    id: "Navigasi:/presensi",
    group: "Navigasi",
    title: "Presensi",
    href: "/presensi",
  },
  { id: "Navigasi:/cuti", group: "Navigasi", title: "Cuti", href: "/cuti" },
  {
    id: "Navigasi:/penggajian",
    group: "Navigasi",
    title: "Penggajian",
    href: "/penggajian",
  },
  { id: "Navigasi:/crm", group: "Navigasi", title: "CRM", href: "/crm" },
  {
    id: "Navigasi:/proyek",
    group: "Navigasi",
    title: "Proyek",
    href: "/proyek",
  },
  {
    id: "Navigasi:/akuntansi",
    group: "Navigasi",
    title: "Akuntansi",
    href: "/akuntansi",
  },
  {
    id: "Navigasi:/faktur",
    group: "Navigasi",
    title: "Faktur",
    href: "/faktur",
  },
  {
    id: "Navigasi:/pos",
    group: "Navigasi",
    title: "POS",
    subtitle: "Kasir",
    href: "/pos",
  },
  {
    id: "Navigasi:/pelatihan",
    group: "Navigasi",
    title: "Pelatihan",
    href: "/pelatihan",
  },
  { id: "Navigasi:/lms", group: "Navigasi", title: "LMS", href: "/lms" },
  {
    id: "Navigasi:/penilaian",
    group: "Navigasi",
    title: "Penilaian 360",
    href: "/penilaian",
  },
  {
    id: "Navigasi:/formulir",
    group: "Navigasi",
    title: "Formulir",
    href: "/formulir",
  },
  {
    id: "Navigasi:/pengumuman",
    group: "Navigasi",
    title: "Pengumuman",
    href: "/pengumuman",
  },
  {
    id: "Navigasi:/obrolan",
    group: "Navigasi",
    title: "Obrolan",
    subtitle: "Chat tim",
    href: "/obrolan",
  },
  {
    id: "Navigasi:/cloud",
    group: "Navigasi",
    title: "Cloud",
    subtitle: "Drive",
    href: "/cloud",
  },
  {
    id: "Navigasi:/laporan",
    group: "Navigasi",
    title: "Laporan",
    href: "/laporan",
  },
];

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
 * Filter + urut grup + cap: navigasi didahulukan (diambil dulu sampai
 * habis), lalu record per grup maksimal 5, total maksimal 30.
 */
export function filterPalette(
  nav: PaletteItem[],
  records: PaletteItem[],
  query: string,
): PaletteItem[] {
  const navHits = nav.filter((item) => matchPaletteItem(item, query));
  const recordHits: PaletteItem[] = [];
  for (const group of PALETTE_GROUP_ORDER) {
    if (group === "Navigasi") continue;
    const hits = records.filter(
      (item) => item.group === group && matchPaletteItem(item, query),
    );
    recordHits.push(...hits.slice(0, PALETTE_GROUP_LIMIT));
  }
  return [...navHits, ...recordHits].slice(0, PALETTE_TOTAL_LIMIT);
}
