"use client";

import * as React from "react";
import { cn } from "cn";

function Table({ className, ...props }: React.ComponentProps<"table">) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [scrollEdges, setScrollEdges] = React.useState({
    left: false,
    right: false,
  });

  const updateScroll = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Fade hanya kalau bagian tersembunyi melewati lebar pita fadenya
    // (1.75rem kiri, 2rem kanan); dengan ambang 2px kolom yang masih terlihat
    // utuh ikut memudar.
    const left = el.scrollLeft > 28;
    const right = el.scrollWidth - el.scrollLeft - el.clientWidth > 32;
    setScrollEdges((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  React.useEffect(() => {
    updateScroll();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateScroll);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [updateScroll]);

  const maskClass =
    scrollEdges.left && scrollEdges.right
      ? "[mask-image:linear-gradient(to_right,transparent,black_1.75rem,black_calc(100%-2rem),transparent)]"
      : scrollEdges.right
        ? "[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)]"
        : scrollEdges.left
          ? "[mask-image:linear-gradient(to_right,transparent,black_1.75rem,black)]"
          : undefined;

  return (
    <div className="relative w-full overflow-hidden rounded-xl border border-border">
      <div
        ref={scrollRef}
        data-slot="table-container"
        onScroll={updateScroll}
        className={cn("w-full overflow-x-auto", maskClass)}
      >
        <table
          data-slot="table"
          className={cn("w-full caption-bottom text-sm", className)}
          {...props}
        />
      </div>
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn(
        "bg-muted/50 dark:bg-white/[0.04] [&_tr]:border-b [&_tr]:border-border",
        className,
      )}
      {...props}
    />
  );
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn(
        "bg-card [&_tr:last-child]:border-0",
        className,
      )}
      {...props}
    />
  );
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "border-t border-border bg-muted/45 font-medium [&>tr]:last:border-b-0",
        className,
      )}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b border-border transition-colors duration-100 hover:bg-accent/45 has-aria-expanded:bg-accent/45 data-[state=selected]:bg-brand-muted/50",
        className,
      )}
      {...props}
    />
  );
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 px-3.5 text-left align-middle text-xs font-semibold tracking-wide text-muted-foreground whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "px-3.5 py-2.5 align-middle text-[13.5px] whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  );
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-3 px-3 pb-2 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
};
