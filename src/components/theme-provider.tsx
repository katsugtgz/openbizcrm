"use client";

import * as React from "react";
import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes";

/**
 * Samakan warna bar browser (dan bilah PWA) dengan tema yang dipakai. Meta
 * theme-color di root layout hanya mengikuti prefers-color-scheme, jadi tanpa
 * ini bar tetap mengikuti tema OS saat pengguna memilih tema sebaliknya lewat
 * toggle. Nilai warna sama dengan viewport.themeColor di app/layout.tsx.
 */
function ThemeColorSync() {
  const { resolvedTheme } = useTheme();
  React.useEffect(() => {
    // Tema belum terbaca saat render pertama: biarkan meta dari server.
    if (!resolvedTheme) return;
    const metas = document.querySelectorAll<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    // Browser memakai tag yang media query-nya cocok dengan tema OS.
    const active =
      typeof window.matchMedia === "function"
        ? Array.from(metas).find(
            (meta) => !meta.media || window.matchMedia(meta.media).matches,
          )
        : metas[0];
    if (active) {
      active.content = resolvedTheme === "dark" ? "#111113" : "#f5f5f7";
    }
  }, [resolvedTheme]);
  return null;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      <ThemeColorSync />
      {children}
    </NextThemesProvider>
  );
}
