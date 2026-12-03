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
    // The browser uses the tag whose media query matches the OS theme, and
    // that choice can change when the OS theme changes. That is why every
    // tag is filled with the same color, so the bar never goes back to the
    // server color.
    for (const meta of metas) {
      meta.content = resolvedTheme === "dark" ? "#111113" : "#f5f5f7";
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
