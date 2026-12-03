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
    // The browser uses the tag whose media query matches the OS theme, and
    // that choice can change when the OS theme changes. That is why every
    // tag is filled with the same color, so the bar never goes back to the
    // server color.
    const color = resolvedTheme === "dark" ? "#111113" : "#f5f5f7";
    const apply = () => {
      document
        .querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
        .forEach((meta) => {
          meta.content = color;
        });
    };
    apply();
    // A client navigation or router.refresh() renders <head> again and
    // replaces the tags with new nodes that carry the server color. The
    // theme did not change, so this effect does not run again: watch <head>.
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true });
    return () => observer.disconnect();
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
