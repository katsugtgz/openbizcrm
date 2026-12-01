"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";

const TABS = [
  { label: "Ringkasan", href: "/akuntansi", exact: true },
  { label: "Jurnal", href: "/akuntansi/jurnal" },
  { label: "Buku Besar", href: "/akuntansi/buku-besar" },
  { label: "Laporan", href: "/akuntansi/laporan" },
  { label: "Aset Tetap", href: "/akuntansi/aset" },
  { label: "Anggaran", href: "/akuntansi/anggaran" },
] as const;

export function AkuntansiNav() {
  const pathname = usePathname();
  const navRef = React.useRef<HTMLElement>(null);
  const [scrollEdges, setScrollEdges] = React.useState({
    left: false,
    right: false,
  });

  const updateScroll = React.useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    // Fade hanya kalau bagian tersembunyi melewati lebar pita fadenya.
    const left = el.scrollLeft > 28;
    const right = el.scrollWidth - el.scrollLeft - el.clientWidth > 36;
    setScrollEdges((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  React.useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const activeLink = el.querySelector<HTMLElement>('[aria-current="page"]');
    // Hanya menggulir bar nav ini: scrollIntoView juga menggulir jendela
    // (block "nearest") ke atas saat hydrasi menemukan nav sudah lewat layar.
    if (activeLink) {
      el.scrollLeft =
        activeLink.offsetLeft - (el.clientWidth - activeLink.offsetWidth) / 2;
    }
    updateScroll();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateScroll);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pathname, updateScroll]);

  const maskClass =
    scrollEdges.left && scrollEdges.right
      ? "[mask-image:linear-gradient(to_right,transparent,black_1.75rem,black_calc(100%-2.25rem),transparent)]"
      : scrollEdges.right
        ? "[mask-image:linear-gradient(to_right,black_calc(100%-2.25rem),transparent)]"
        : scrollEdges.left
          ? "[mask-image:linear-gradient(to_right,transparent,black_1.75rem,black)]"
          : undefined;

  return (
    <div className="relative w-fit max-w-full overflow-hidden rounded-xl border border-border bg-muted/60 dark:bg-card/85">
      <nav
        ref={navRef}
        aria-label="Submenu Akuntansi"
        onScroll={updateScroll}
        className={cn(
          "flex items-center gap-1 overflow-x-auto p-1 scroll-pl-1 snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          maskClass,
        )}
      >
        {TABS.map((tab) => {
          const active =
            "exact" in tab && tab.exact
              ? pathname === tab.href
              : pathname?.startsWith(tab.href);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex min-h-10 shrink-0 snap-start items-center rounded-lg px-2.5 py-2 text-[13px] font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0 sm:px-3.5 sm:py-1.5",
                active
                  ? "bg-card font-semibold text-foreground shadow-elevation-low dark:bg-secondary dark:ring-1 dark:ring-border-strong/75"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
