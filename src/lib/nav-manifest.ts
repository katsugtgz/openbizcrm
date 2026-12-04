/**
 * Single source of truth for workspace navigation groups and command palette
 * navigation commands. Pure TypeScript (no React or icon component imports) so
 * both client shell components and server/palette helpers can share it safely.
 */

export type NavIconName =
  | "layout-dashboard"
  | "bar-chart-3"
  | "users"
  | "fingerprint"
  | "calendar-days"
  | "wallet"
  | "graduation-cap"
  | "book-open"
  | "award"
  | "shield-alert"
  | "handshake"
  | "kanban"
  | "receipt"
  | "shopping-cart"
  | "landmark"
  | "message-square"
  | "megaphone"
  | "file-spreadsheet"
  | "cloud"
  | "settings";

export interface NavItem {
  label: string;
  href: string;
  icon: NavIconName;
  subtitle?: string;
  soon?: boolean;
}

export interface NavGroup {
  title: string;
  items: readonly NavItem[];
}

export interface NavCommand {
  id: string;
  group: "Navigasi";
  title: string;
  subtitle?: string;
  href: string;
}

export const NAV_GROUPS: readonly NavGroup[] = [
  {
    title: "Utama",
    items: [
      { label: "Dashboard", href: "/dashboard", icon: "layout-dashboard" },
      { label: "Laporan", href: "/laporan", icon: "bar-chart-3" },
    ],
  },
  {
    title: "SDM & Tim",
    items: [
      { label: "Karyawan", href: "/karyawan", icon: "users" },
      { label: "Presensi", href: "/presensi", icon: "fingerprint" },
      { label: "Cuti", href: "/cuti", icon: "calendar-days" },
      { label: "Penggajian", href: "/penggajian", icon: "wallet" },
      { label: "Pelatihan", href: "/pelatihan", icon: "graduation-cap" },
      { label: "LMS", href: "/lms", icon: "book-open" },
      { label: "Penilaian 360", href: "/penilaian", icon: "award" },
      {
        label: "Poin Penalti",
        href: "/penalti",
        icon: "shield-alert",
        subtitle: "HRM",
      },
    ],
  },
  {
    title: "Operasi & Penjualan",
    items: [
      { label: "CRM", href: "/crm", icon: "handshake" },
      { label: "Proyek", href: "/proyek", icon: "kanban" },
      { label: "Faktur", href: "/faktur", icon: "receipt" },
      {
        label: "POS",
        href: "/pos",
        icon: "shopping-cart",
        subtitle: "Kasir",
      },
    ],
  },
  {
    title: "Keuangan",
    items: [{ label: "Akuntansi", href: "/akuntansi", icon: "landmark" }],
  },
  {
    title: "Ruang Kerja",
    items: [
      {
        label: "Obrolan",
        href: "/obrolan",
        icon: "message-square",
        subtitle: "Chat tim",
      },
      { label: "Pengumuman", href: "/pengumuman", icon: "megaphone" },
      { label: "Formulir", href: "/formulir", icon: "file-spreadsheet" },
      { label: "Cloud", href: "/cloud", icon: "cloud", subtitle: "Drive" },
      { label: "Pengaturan", href: "#", icon: "settings", soon: true },
    ],
  },
] as const;

/** Derive active command palette navigation commands from NAV_GROUPS. */
export function getNavCommands(): NavCommand[] {
  return NAV_GROUPS.flatMap((group) => group.items)
    .filter((item) => !item.soon && item.href !== "#")
    .map((item) => ({
      id: `Navigasi:${item.href}`,
      group: "Navigasi" as const,
      title: item.label,
      ...(item.subtitle ? { subtitle: item.subtitle } : {}),
      href: item.href,
    }));
}

/** Check whether a nav item matches the current pathname (exact or sub-route). */
export function isNavItemActive(
  pathname: string | null,
  item: NavItem,
): boolean {
  if (!pathname || item.soon || item.href === "#") return false;
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

/** Find the first active navigation group and item for breadcrumb display. */
export function findActiveNav(
  pathname: string | null,
): { group: string; item: NavItem } | null {
  if (!pathname) return null;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (isNavItemActive(pathname, item)) {
        return { group: group.title, item };
      }
    }
  }
  return null;
}
