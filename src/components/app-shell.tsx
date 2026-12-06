"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { signOutAction } from "@/app/actions/sign-out";
import { switchOrgAction } from "@/app/actions/switch-org";
import { HRM_EXTRA_NAV } from "@/config/hrm-nav";
import {
  Award,
  BarChart3,
  BookOpen,
  Bot,
  Building2,
  CalendarDays as CalendarDaysIcon,
  Check,
  ChevronDown,
  ChevronRight,
  CloudIcon,
  FileSpreadsheet,
  Fingerprint,
  GraduationCap,
  Handshake,
  Kanban,
  Landmark,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  MessageCircle,
  MessageSquare,
  Receipt,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Users,
  Wallet,
} from "lucide-react";
import { cn } from "cn";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  CommandPalette,
  CommandPaletteTrigger,
} from "@/components/palette/command-palette";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";

export interface ShellUser {
  name: string;
  email: string;
  organizationId: string | null;
  organizationName?: string | null;
}

export interface ShellOrg {
  id: string;
  name: string;
  role: string;
}

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  soon?: boolean;
}

interface NavGroup {
  title: string;
  items: readonly NavItem[];
}

const NAV_GROUPS: readonly NavGroup[] = [
  {
    title: "Utama",
    items: [
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { label: "Laporan", href: "/laporan", icon: BarChart3 },
    ],
  },
  {
    title: "SDM & Tim",
    items: [
      { label: "Karyawan", href: "/karyawan", icon: Users },
      { label: "Presensi", href: "/presensi", icon: Fingerprint },
      { label: "Cuti", href: "/cuti", icon: CalendarDaysIcon },
      { label: "Penggajian", href: "/penggajian", icon: Wallet },
      { label: "Pelatihan", href: "/pelatihan", icon: GraduationCap },
      { label: "LMS", href: "/lms", icon: BookOpen },
      { label: "Penilaian 360", href: "/penilaian", icon: Award },
      { label: "Poin Penalti", href: "/penalti", icon: ShieldAlert },
      ...HRM_EXTRA_NAV,
    ],
  },
  {
    title: "Operasi & Penjualan",
    items: [
      { label: "CRM", href: "/crm", icon: Handshake },
      { label: "Proyek", href: "/proyek", icon: Kanban },
      { label: "Faktur", href: "/faktur", icon: Receipt },
      { label: "POS", href: "/pos", icon: ShoppingCart },
    ],
  },
  {
    title: "Keuangan",
    items: [{ label: "Akuntansi", href: "/akuntansi", icon: Landmark }],
  },
  {
    title: "Ruang Kerja",
    items: [
      { label: "Obrolan", href: "/obrolan", icon: MessageSquare },
      { label: "Asisten AI", href: "/asisten", icon: Bot },
      { label: "WhatsApp", href: "/whatsapp", icon: MessageCircle },
      { label: "Pengumuman", href: "/pengumuman", icon: Megaphone },
      { label: "Formulir", href: "/formulir", icon: FileSpreadsheet },
      { label: "Cloud", href: "/cloud", icon: CloudIcon },
      { label: "Pengaturan", href: "/pengaturan", icon: Settings },
    ],
  },
] as const;

const ALL_NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

function findActiveNav(pathname: string | null) {
  if (!pathname) return null;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (item.href !== "#" && pathname.startsWith(item.href)) {
        return { group: group.title, item };
      }
    }
  }
  return null;
}

function NavLinks({
  onNavigate,
  mobile = false,
}: {
  onNavigate?: () => void;
  mobile?: boolean;
}) {
  const pathname = usePathname();
  return (
    <nav aria-label="Menu utama" className="flex flex-col gap-3.5 pb-6">
      {NAV_GROUPS.map((group) => (
        <div key={group.title} className="flex flex-col gap-0.5">
          <p className="px-2.5 pb-0.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            {group.title}
          </p>
          {group.items.map(({ label, href, icon: Icon, soon }) => {
            if (soon) {
              return (
                <span
                  key={label}
                  aria-disabled="true"
                  className={cn(
                    "flex cursor-default items-center gap-2.5 rounded-lg px-2.5 font-medium text-muted-foreground select-none",
                    mobile ? "min-h-11 py-2.5 text-sm" : "py-1.5 text-[13px]",
                  )}
                >
                  <Icon
                    className="size-4 shrink-0 text-muted-foreground/75"
                    aria-hidden="true"
                  />
                  {label}
                  <Badge
                    variant="neutral"
                    className="ml-auto h-5 px-1.5 text-[11px] font-medium"
                  >
                    Segera
                  </Badge>
                </span>
              );
            }

            const active =
              href !== "#" && pathname !== null && pathname.startsWith(href);
            return (
              <Link
                key={label}
                href={href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group flex items-center gap-2.5 rounded-lg px-2.5 font-medium transition-colors duration-150",
                  mobile ? "min-h-11 py-2.5 text-sm" : "py-1.5 text-[13px]",
                  active
                    ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground shadow-2xs"
                    : "text-muted-foreground hover:bg-sidebar-accent/65 hover:text-foreground",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar",
                )}
              >
                <Icon
                  className={cn(
                    "size-4 shrink-0 transition-colors",
                    active
                      ? "text-brand"
                      : "text-muted-foreground/85 group-hover:text-foreground",
                  )}
                  aria-hidden="true"
                />
                {label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function Brand() {
  return (
    <Link
      href="/dashboard"
      className="group flex items-center gap-2.5 rounded-xl px-1 py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar"
    >
      <BrandMark size="md" />
      <div className="flex min-w-0 flex-col">
        <span className="font-heading text-[15px] leading-tight font-semibold tracking-tight text-foreground">
          OpenBizCRM
        </span>
        <span className="text-[11px] leading-tight text-muted-foreground">
          Business Suite
        </span>
      </div>
    </Link>
  );
}

function UserMenu({ user }: { user: ShellUser }) {
  const [pending, startTransition] = useTransition();
  const initials = user.name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="size-10 rounded-full p-0 hover:bg-accent sm:h-9 sm:w-auto sm:gap-2 sm:px-1.5 sm:pr-2.5"
          aria-label={`Menu pengguna: ${user.name}`}
        >
          <Avatar className="size-8 border border-border sm:size-7">
            <AvatarFallback className="bg-brand-muted text-xs font-semibold text-brand-muted-foreground sm:text-[11px]">
              {initials || "P"}
            </AvatarFallback>
          </Avatar>
          <span className="hidden max-w-28 truncate text-[13px] font-medium text-foreground sm:inline">
            {user.name}
          </span>
          <ChevronDown
            className="hidden size-3.5 text-muted-foreground sm:inline"
            aria-hidden="true"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="flex flex-col gap-0.5 px-2 py-1.5">
          <span className="truncate text-sm font-semibold text-foreground">
            {user.name}
          </span>
          <span className="truncate text-xs font-normal text-muted-foreground">
            {user.email}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={pending}
          onSelect={(event) => {
            event.preventDefault();
            startTransition(async () => {
              await signOutAction();
            });
          }}
        >
          <LogOut className="size-4" aria-hidden="true" />
          {pending ? "Memproses…" : "Keluar"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

function OrgSwitcher({
  user,
  organizations,
  activeOrgId,
}: {
  user: ShellUser;
  organizations?: readonly ShellOrg[];
  activeOrgId?: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = useTransition();
  const currentId = activeOrgId ?? user.organizationId ?? null;
  const currentOrg = organizations?.find((o) => o.id === currentId);
  const label =
    currentOrg?.name ||
    user.organizationName?.trim() ||
    (currentId ? `Org ${currentId.slice(0, 8)}…` : "Organisasi");

  if (!organizations || organizations.length === 0) {
    return (
      <div
        className="flex max-w-[205px] min-w-0 items-center gap-2 rounded-full bg-muted/70 px-3 py-1.5 sm:max-w-[240px]"
        title={
          user.organizationName ?? user.organizationId ?? "Tanpa organisasi"
        }
      >
        <Building2
          className="size-3.5 shrink-0 text-brand-text"
          aria-hidden="true"
        />
        <span className="truncate text-xs font-semibold text-foreground">
          {label}
        </span>
      </div>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          aria-label={`Organisasi aktif: ${label}. Ganti organisasi`}
          className="h-8 max-w-[220px] min-w-0 gap-1.5 rounded-full bg-muted/70 px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted sm:max-w-[260px]"
        >
          <Building2
            className="size-3.5 shrink-0 text-brand-text"
            aria-hidden="true"
          />
          <span className="truncate">{pending ? "Mengganti…" : label}</span>
          <ChevronDown
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-68">
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
          Organisasi Tersedia
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {organizations.map((org) => {
          const isActive = org.id === currentId;
          return (
            <DropdownMenuItem
              key={org.id}
              disabled={pending}
              onSelect={(event) => {
                if (isActive) return;
                event.preventDefault();
                setOpen(false);
                startTransition(async () => {
                  const fd = new FormData();
                  fd.set("orgId", org.id);
                  const res = await switchOrgAction(fd);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  if (res.redirectUrl) {
                    window.location.assign(res.redirectUrl);
                    return;
                  }
                  toast.success(`Beralih ke ${org.name}`);
                  // H7: Nested detail routes (e.g. /karyawan/<id>, /faktur/<id>)
                  // or query params (e.g. /obrolan?c=<id>, /cloud?folder=<id>)
                  // hold Org A entity IDs that 404 or leak across orgs — bounce
                  // cleanly to the parent module index without Org A query params.
                  const currentPath =
                    typeof window !== "undefined"
                      ? window.location.pathname
                      : "";
                  const segments = currentPath.split("/").filter(Boolean);
                  const hasQuery =
                    typeof window !== "undefined" &&
                    window.location.search.length > 0;
                  if (
                    segments.length > 1 ||
                    (segments.length === 1 && hasQuery)
                  ) {
                    router.replace(`/${segments[0]}`);
                  }
                  router.refresh();
                });
              }}
              className="flex items-center justify-between gap-2"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Check
                  className={cn(
                    "size-3.5 shrink-0 text-brand",
                    isActive ? "opacity-100" : "opacity-0",
                  )}
                  aria-hidden="true"
                />
                <span className="truncate font-medium">{org.name}</span>
              </span>
              <Badge variant="neutral" className="shrink-0 text-[10px]">
                {ROLE_LABEL[org.role] ?? org.role}
              </Badge>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppShell({
  user,
  organizations,
  activeOrgId,
  children,
}: {
  user: ShellUser;
  organizations?: readonly ShellOrg[];
  activeOrgId?: string | null;
  children: React.ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const pathname = usePathname();
  const activeNav = findActiveNav(pathname);

  return (
    <div className="flex min-h-dvh bg-background">
      {/* AstryX a11y pattern: skip link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:rounded-lg focus:bg-primary focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground focus:shadow-elevation-med"
      >
        Langsung ke konten utama
      </a>

      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar lg:flex">
        <div className="flex h-14 shrink-0 items-center border-b border-sidebar-border px-4">
          <Brand />
        </div>
        <div className="relative flex-1 overflow-hidden">
          <div className="h-full overflow-y-auto px-3 pt-3">
            <NavLinks />
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-sidebar to-transparent"
          />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="app-shell-header sticky top-0 z-40 flex h-14 items-center gap-1.5 border-b border-border bg-background/85 px-3 backdrop-blur-md supports-backdrop-filter:bg-background/75 sm:gap-2.5 sm:px-6">
          {/* Mobile nav */}
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="rounded-full lg:hidden"
                aria-label="Buka menu navigasi"
              >
                <Menu className="size-5" aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent
              side="left"
              aria-describedby={undefined}
              className="flex w-72 flex-col gap-0 bg-sidebar p-0"
            >
              <SheetHeader className="shrink-0 border-b border-sidebar-border px-4 py-3.5">
                <SheetTitle asChild>
                  <div>
                    <Brand />
                  </div>
                </SheetTitle>
              </SheetHeader>
              <div className="relative flex-1 overflow-hidden">
                <div className="h-full overflow-y-auto px-3 pt-3">
                  <NavLinks mobile onNavigate={() => setMobileOpen(false)} />
                </div>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-sidebar to-transparent"
                />
              </div>
            </SheetContent>
          </Sheet>

          <OrgSwitcher
            user={user}
            organizations={organizations}
            activeOrgId={activeOrgId}
          />

          {activeNav && (
            <nav
              aria-label="Breadcrumb"
              className="hidden items-center gap-1.5 text-xs text-muted-foreground xl:flex"
            >
              <ChevronRight
                className="size-3.5 text-muted-foreground/60"
                aria-hidden="true"
              />
              <span>{activeNav.group}</span>
              <ChevronRight
                className="size-3.5 text-muted-foreground/60"
                aria-hidden="true"
              />
              <span className="font-medium text-foreground" aria-current="page">
                {activeNav.item.label}
              </span>
            </nav>
          )}

          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <CommandPaletteTrigger />
            <ThemeToggle />
            <UserMenu user={user} />
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          // scroll-mt-16: target skip link tidak tertutup header sticky (56px).
          className="flex-1 scroll-mt-16 px-4 py-5 outline-none sm:px-6 sm:py-6 lg:px-8"
        >
          {/* H7: Key subtree on activeOrgId so switching orgs remounts all
              client forms, WA session panels, and AI state cleanly. */}
          <div
            key={activeOrgId ?? "no-org"}
            className="mx-auto w-full max-w-7xl"
          >
            {children}
          </div>
        </main>
      </div>
      <CommandPalette />
    </div>
  );
}

export { ALL_NAV_ITEMS };
