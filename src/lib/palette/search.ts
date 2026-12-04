/**
 * Pencarian record sisi server untuk command palette (SPEC #40).
 * Org-scoped + member guard; daftar di-cap lalu difilter di memori —
 * cukup untuk P1, ganti ilike per-tabel bila org membesar.
 */
import { requireOrgRole } from "@/lib/org-scope";
import { listEmployees } from "@/lib/repos/hrm-repo";
import { listCompanies, listContacts } from "@/lib/repos/crm-repo";
import { listDeals } from "@/lib/deals/service";
import { listProjects } from "@/lib/repos/project-repo";
import { formatIDR } from "@/lib/money";
import { filterRecordsByGroup, type PaletteItem } from "./filter";

/** Cap baca per entitas sebelum filter (jaga latency tiap keystroke). */
const SEARCH_FETCH_LIMIT = 50;

export async function searchPaletteRecords(
  userId: string,
  orgId: string,
  query: string,
): Promise<PaletteItem[]> {
  await requireOrgRole(userId, orgId, "member");
  if (!query.trim()) return [];

  const [employees, contacts, companies, deals, projects] = await Promise.all([
    listEmployees(orgId, { limit: SEARCH_FETCH_LIMIT }),
    listContacts(orgId, undefined, SEARCH_FETCH_LIMIT),
    listCompanies(orgId, SEARCH_FETCH_LIMIT),
    listDeals(orgId, undefined, SEARCH_FETCH_LIMIT),
    listProjects(orgId, SEARCH_FETCH_LIMIT),
  ]);

  const candidates: PaletteItem[] = [
    ...employees.map((e): PaletteItem => ({
      id: `Karyawan:${e.id}`,
      group: "Karyawan",
      title: e.name,
      subtitle: e.employeeNo,
      href: `/karyawan/${e.id}`,
    })),
    ...contacts.map((c): PaletteItem => ({
      id: `Kontak:${c.id}`,
      group: "Kontak",
      title: c.name,
      subtitle: c.position ?? undefined,
      href: "/crm",
    })),
    ...companies.map((c): PaletteItem => ({
      id: `Perusahaan:${c.id}`,
      group: "Perusahaan",
      title: c.name,
      subtitle: c.industry ?? undefined,
      href: "/crm/perusahaan",
    })),
    ...deals.map((d): PaletteItem => ({
      id: `Deal:${d.id}`,
      group: "Deal",
      title: d.title,
      subtitle: formatIDR(d.value),
      href: `/crm/${d.id}`,
    })),
    ...projects.map((p): PaletteItem => ({
      id: `Proyek:${p.id}`,
      group: "Proyek",
      title: p.name,
      subtitle: p.code,
      href: `/proyek/${p.id}`,
    })),
  ];

  // Filter + cap per grup sesuai PALETTE_GROUP_ORDER; klien menggabungkan
  // dengan navigasi tanpa memfilter ulang record.
  return filterRecordsByGroup(candidates, query);
}
