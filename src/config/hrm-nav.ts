import type * as React from "react";
import {
  BriefcaseBusiness,
  Clock,
  Laptop,
  MapPin,
  PiggyBank,
  ReceiptText,
  UtensilsCrossed,
} from "lucide-react";

export interface HrmNavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  soon?: boolean;
}

/**
 * Extra HRM module nav links (populated in M2). Kept separate from
 * app-shell.tsx so M1 and M2 remain strictly disjoint.
 */
export const HRM_EXTRA_NAV: readonly HrmNavItem[] = [
  { label: "Shift Kerja", href: "/shift", icon: Clock },
  { label: "WFH / WFA", href: "/wfh", icon: Laptop },
  { label: "Kunjungan", href: "/kunjungan", icon: MapPin },
  { label: "Reimbursement", href: "/reimbursement", icon: ReceiptText },
  { label: "Kantin", href: "/kantin", icon: UtensilsCrossed },
  { label: "Rekrutmen", href: "/rekrutmen", icon: BriefcaseBusiness },
  { label: "Simpan Pinjam", href: "/simpan-pinjam", icon: PiggyBank },
] as const;
