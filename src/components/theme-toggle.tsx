"use client";

import * as React from "react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

/**
 * Tombol ganti tema terang/gelap (next-themes).
 * Merender kedua ikon lewat CSS `.dark` agar tidak memicu hydration mismatch.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme();

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      aria-label="Ganti tema tampilan"
      title="Ganti tema terang/gelap"
      className={cn(
        "relative rounded-full text-foreground/75 hover:text-foreground",
        className,
      )}
    >
      <Moon
        className="size-4 scale-100 rotate-0 transition-transform duration-200 dark:scale-0 dark:-rotate-90"
        aria-hidden="true"
      />
      <Sun
        className="absolute size-4 scale-0 rotate-90 transition-transform duration-200 dark:scale-100 dark:rotate-0"
        aria-hidden="true"
      />
      <span className="sr-only">Ganti tema tampilan</span>
    </Button>
  );
}
