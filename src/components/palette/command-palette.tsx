"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { searchPaletteAction } from "@/app/actions/palette-search";
import {
  NAV_COMMANDS,
  combinePaletteResults,
  normalizePaletteQuery,
  type PaletteItem,
} from "@/lib/palette/filter";
import { Button } from "@/components/ui/button";

/** Jeda debounce pencarian record sisi server per keystroke. */
const SEARCH_DEBOUNCE_MS = 200;

export interface CommandPaletteProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export interface CommandPaletteTriggerProps {
  onOpen: () => void;
}

/**
 * Command palette Ctrl+K (SPEC #40, CRM P1) — dependency-free: tanpa cmdk,
 * dialog + navigasi keyboard hand-rolled. Mount sekali di app-shell.
 */
export function CommandPalette({
  open,
  onOpenChange,
}: CommandPaletteProps = {}) {
  const isControlled = open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const isOpen = isControlled ? open : uncontrolledOpen;

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const inputRef = React.useRef<HTMLInputElement>(null);
  const previousFocusRef = React.useRef<HTMLElement | null>(null);

  /**
   * Focus returns to the element from before the palette only on dismiss
   * (Escape, backdrop, Ctrl+K). After a page is picked, focus belongs to
   * the new page.
   */
  const close = React.useCallback(
    (restoreFocus = true) => {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      setOpen(false);
      if (restoreFocus && prev && prev.isConnected) {
        requestAnimationFrame(() => prev.focus());
      }
    },
    [setOpen],
  );

  React.useEffect(() => {
    function toggleOpen() {
      if (isOpen) {
        close();
        return;
      }
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setOpen(true);
    }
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
      toggleOpen();
    }
    document.addEventListener("keydown", onKey);
    // Backwards-compat listener solely for legacy uncontrolled callers/tests.
    if (!isControlled) {
      document.addEventListener("palette:toggle", toggleOpen);
    }
    return () => {
      document.removeEventListener("keydown", onKey);
      if (!isControlled) {
        document.removeEventListener("palette:toggle", toggleOpen);
      }
    };
  }, [isControlled, isOpen, close, setOpen]);

  React.useEffect(() => {
    if (!isOpen) {
      previousFocusRef.current = null;
      return;
    }
    if (
      !previousFocusRef.current &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== inputRef.current
    ) {
      previousFocusRef.current = document.activeElement;
    }
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [isOpen]);

  if (!isOpen) return null;

  return <CommandPaletteDialog inputRef={inputRef} onClose={close} />;
}

function CommandPaletteDialog({
  inputRef,
  onClose,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  onClose: (restoreFocus?: boolean) => void;
}) {
  const router = useRouter();
  const [query, setQuery] = React.useState("");
  const [recordsState, setRecordsState] = React.useState<{
    query: string;
    items: PaletteItem[];
  }>({ query: "", items: [] });
  const [active, setActive] = React.useState(0);

  const normalizedQuery = normalizePaletteQuery(query);

  React.useEffect(() => {
    if (!normalizedQuery) return;
    let cancelled = false;
    const id = setTimeout(async () => {
      try {
        const items = await searchPaletteAction(normalizedQuery);
        if (!cancelled) {
          setRecordsState({ query: normalizedQuery, items });
          setActive(0);
        }
      } catch {
        if (!cancelled) {
          setRecordsState({ query: normalizedQuery, items: [] });
        }
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [normalizedQuery]);

  const activeRecords = React.useMemo(
    () =>
      normalizedQuery && recordsState.query === normalizedQuery
        ? recordsState.items
        : [],
    [normalizedQuery, recordsState],
  );

  const results = React.useMemo(
    () => combinePaletteResults(NAV_COMMANDS, activeRecords, query),
    [activeRecords, query],
  );
  const clamped = results.length === 0 ? 0 : active % results.length;

  function go(item: PaletteItem) {
    onClose(false);
    // The search field unmounts here, so park focus on the page region. The
    // shell's <main> persists across route changes; a null (no shell) is a no-op.
    document.getElementById("main-content")?.focus();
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
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      // Modal focus trap: keep keyboard focus on combobox while open.
      e.preventDefault();
      inputRef.current?.focus();
    }
  }

  const rows = React.useMemo(
    () =>
      results.map((item, i) => ({
        item,
        showHeader: i === 0 || results[i - 1].group !== item.group,
      })),
    [results],
  );

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[12vh]">
      {/* Backdrop sebagai tombol sungguhan, bukan div ber-handler. tabindex -1
          + preventDefault di mousedown: urutan Tab dan fokus tidak berubah;
          Escape tetap jalan pintas keyboard-nya. */}
      <button
        type="button"
        tabIndex={-1}
        aria-label="Tutup pencarian"
        className="absolute inset-0 cursor-default bg-black/40 backdrop-blur-xs dark:bg-black/65"
        onMouseDown={(e) => {
          e.preventDefault();
          onClose();
        }}
        // click tanpa mousedown (element.click(), teknologi bantuan) juga menutup.
        onClick={() => onClose()}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pencarian cepat"
        onMouseDown={(e) => {
          // The input is the only element allowed to take focus. Without
          // this, a click on the icon, the list padding or the footer takes
          // focus off the input, and Tab and Escape (handled on the input)
          // stop working.
          if (e.target !== inputRef.current) e.preventDefault();
        }}
        className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-elevation-high animate-in fade-in-0 zoom-in-95 duration-150"
      >
        <div className="flex items-center gap-2.5 border-b border-border px-4">
          <Search
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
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
            className="h-12 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <kbd className="hidden shrink-0 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground sm:block">
            ESC
          </kbd>
        </div>
        <ul
          id="palette-listbox"
          role="listbox"
          aria-label="Hasil pencarian"
          className="max-h-[44vh] overflow-y-auto p-2"
        >
          {results.length === 0 && (
            <li className="px-3 py-8 text-center text-sm text-muted-foreground">
              {query.trim()
                ? "Tidak ada hasil."
                : "Ketik untuk mencari halaman atau record."}
            </li>
          )}
          {rows.map(({ item, showHeader }, i) => {
            const isSelected = i === clamped;
            return (
              <React.Fragment key={item.id}>
                {showHeader && (
                  <li
                    aria-hidden="true"
                    className="px-3 pt-2.5 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase"
                  >
                    {item.group}
                  </li>
                )}
                <li
                  id={`palette-opt-${item.id}`}
                  role="option"
                  aria-selected={isSelected}
                  onMouseMove={() => setActive(i)}
                  onMouseDown={() => go(item)}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm transition-colors",
                    isSelected
                      ? "bg-accent font-medium text-accent-foreground"
                      : "text-foreground/90",
                  )}
                >
                  <span className="truncate">{item.title}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    {item.subtitle && (
                      <span className="text-xs text-muted-foreground">
                        {item.subtitle}
                      </span>
                    )}
                    {isSelected && (
                      <CornerDownLeft
                        className="size-3.5 text-brand-text"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </li>
              </React.Fragment>
            );
          })}
        </ul>
        <div className="flex items-center gap-4 border-t border-border bg-muted/35 px-4 py-2 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-card px-1 py-0.5 font-mono text-[11px]">
              ↑↓
            </kbd>
            navigasi
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-card px-1 py-0.5 font-mono text-[11px]">
              Enter
            </kbd>
            buka
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-card px-1 py-0.5 font-mono text-[11px]">
              Esc
            </kbd>
            tutup
          </span>
        </div>
      </div>
    </div>
  );
}

/** Tombol pemicu di header — setara menekan Ctrl+K. */
export function CommandPaletteTrigger({ onOpen }: CommandPaletteTriggerProps) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={onOpen}
      aria-label="Buka pencarian cepat (Ctrl+K)"
      className="size-10 rounded-full border-transparent bg-transparent p-0 text-foreground/75 shadow-none hover:bg-accent hover:text-foreground md:h-9 md:w-60 md:justify-between md:border-border md:bg-card md:px-3.5 md:text-muted-foreground md:shadow-2xs md:hover:border-border-strong md:hover:bg-card md:hover:text-foreground"
    >
      <span className="flex items-center gap-2 truncate">
        <Search className="size-4 shrink-0 md:size-3.5" aria-hidden="true" />
        <span className="hidden truncate text-xs md:inline">
          Cari halaman, data…
        </span>
      </span>
      <kbd className="hidden shrink-0 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground md:block">
        Ctrl+K
      </kbd>
    </Button>
  );
}
