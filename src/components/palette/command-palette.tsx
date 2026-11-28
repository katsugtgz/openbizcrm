"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { searchPaletteAction } from "@/app/actions/palette-search";
import {
  NAV_COMMANDS,
  filterPalette,
  type PaletteItem,
} from "@/lib/palette/filter";
import { Button } from "@/components/ui/button";

/** Jeda debounce pencarian record sisi server per keystroke. */
const SEARCH_DEBOUNCE_MS = 200;

/**
 * Command palette Ctrl+K (SPEC #40, CRM P1) — dependency-free: tanpa cmdk,
 * dialog + navigasi keyboard hand-rolled. Mount sekali di app-shell
 * (lihat .integration/impl-appendix-readme.md).
 */
export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [records, setRecords] = React.useState<PaletteItem[]>([]);
  const [active, setActive] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const close = React.useCallback(() => {
    setOpen(false);
    setQuery("");
    setRecords([]);
    setActive(0);
  }, []);

  // Ctrl+K / Cmd+K global — diabaikan saat mengetik di field agar tak
  // membajak input (kecuali field palette itu sendiri).
  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey)) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName ?? "";
      const inField =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        el?.isContentEditable;
      if (inField && el !== inputRef.current) return;
      e.preventDefault();
      setOpen((was) => !was);
    }
    // Tombol header (CommandPaletteTrigger) tak bisa mensintesis keydown
    // tepercaya — ia kirim CustomEvent ini sebagai gantinya.
    function onToggle() {
      setOpen((was) => !was);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("palette:toggle", onToggle);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("palette:toggle", onToggle);
    };
  }, []);

  // Buka selalu bersih: close() me-reset query/records/active, jadi
  // effect ini hanya fokus (tanpa setState — react-hooks/set-state).
  React.useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // Pencarian record debounced; navigasi difilter lokal (sinkron).
  // records dikosongkan di onChange saat query jadi kosong (bukan di sini)
  // agar effect ini murni subscribe async (react-hooks/set-state).
  React.useEffect(() => {
    if (!open || !query.trim()) return;
    let cancelled = false;
    const id = setTimeout(async () => {
      try {
        const items = await searchPaletteAction(query);
        if (!cancelled) {
          setRecords(items);
          setActive(0);
        }
      } catch {
        if (!cancelled) setRecords([]);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [open, query]);

  const results = React.useMemo(
    () => filterPalette(NAV_COMMANDS, records, query),
    [records, query],
  );
  const clamped = results.length === 0 ? 0 : active % results.length;

  function go(item: PaletteItem) {
    close();
    router.push(item.href);
  }

  function onInputKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (results.length === 0 ? 0 : (a + 1) % results.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) =>
        results.length === 0 ? 0 : (a - 1 + results.length) % results.length,
      );
    } else if (e.key === "Enter") {
      const item = results[clamped];
      if (item) go(item);
    } else if (e.key === "Escape") {
      close();
    }
  }

  // Tandai awal tiap grup SEBELUM render (tanpa mutasi saat map —
  // react-hooks/immutability): item i = awal grup bila grupnya beda dgn i-1.
  const rows = React.useMemo(
    () =>
      results.map((item, i) => ({
        item,
        showHeader: i === 0 || results[i - 1].group !== item.group,
      })),
    [results],
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pencarian cepat"
        className="w-full max-w-lg overflow-hidden rounded-lg border bg-background shadow-lg"
      >
        <div className="flex items-center gap-2 border-b px-3">
          <Search
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              const value = e.target.value;
              setQuery(value);
              setActive(0);
              // Hasil basi tak boleh bertahan saat query dikosongkan.
              if (!value.trim()) setRecords([]);
            }}
            onKeyDown={onInputKey}
            placeholder="Cari halaman atau record…"
            aria-label="Cari halaman atau record"
            aria-expanded="true"
            aria-controls="palette-listbox"
            aria-activedescendant={
              results[clamped]
                ? `palette-opt-${results[clamped].id}`
                : undefined
            }
            role="combobox"
            autoComplete="off"
            className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd className="hidden shrink-0 rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground sm:block">
            ESC
          </kbd>
        </div>
        <ul
          id="palette-listbox"
          role="listbox"
          aria-label="Hasil pencarian"
          className="max-h-[40vh] overflow-y-auto p-2"
        >
          {results.length === 0 && (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              {query.trim()
                ? "Tidak ada hasil."
                : "Ketik untuk mencari halaman atau record."}
            </li>
          )}
          {rows.map(({ item, showHeader }, i) => {
            return (
              <React.Fragment key={item.id}>
                {showHeader && (
                  <li
                    aria-hidden="true"
                    className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    {item.group}
                  </li>
                )}
                <li
                  id={`palette-opt-${item.id}`}
                  role="option"
                  aria-selected={i === clamped}
                  onMouseMove={() => setActive(i)}
                  onMouseDown={(e) => {
                    // mousedown (bukan click): sebelum blur menutup panel.
                    e.preventDefault();
                    go(item);
                  }}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-2 rounded-md px-3 py-2 text-sm",
                    i === clamped && "bg-accent text-accent-foreground",
                  )}
                >
                  <span className="truncate">{item.title}</span>
                  {item.subtitle && (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {item.subtitle}
                    </span>
                  )}
                </li>
              </React.Fragment>
            );
          })}
        </ul>
        <div className="flex gap-3 border-t px-3 py-2 text-[11px] text-muted-foreground">
          <span>↑↓ navigasi</span>
          <span>Enter buka</span>
          <span>Esc tutup</span>
        </div>
      </div>
    </div>
  );
}

/** Tombol pemicu di header (opsional) — setara menekan Ctrl+K. */
export function CommandPaletteTrigger() {
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => document.dispatchEvent(new CustomEvent("palette:toggle"))}
      aria-label="Buka pencarian cepat (Ctrl+K)"
      className="gap-2 text-muted-foreground"
    >
      <Search className="size-4" aria-hidden="true" />
      <span className="hidden md:inline">Cari…</span>
      <kbd className="hidden rounded border px-1 text-[10px] md:block">
        Ctrl+K
      </kbd>
    </Button>
  );
}
