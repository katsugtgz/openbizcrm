import * as React from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "cn";

export type StatTone =
  | "neutral"
  | "brand"
  | "success"
  | "warning"
  | "error"
  | "orange"
  | "purple"
  | "teal";

const ICON_TONE: Record<StatTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  brand: "bg-brand-muted text-brand-muted-foreground",
  success: "bg-status-success-bg text-status-success-fg",
  warning: "bg-status-warning-bg text-status-warning-fg",
  error: "bg-status-error-bg text-status-error-fg",
  orange: "bg-status-orange-bg text-status-orange-fg",
  purple: "bg-status-purple-bg text-status-purple-fg",
  teal: "bg-status-teal-bg text-status-teal-fg",
};

/**
 * Kartu metrik KPI terinspirasi template Dashboard AstryX:
 * label senyap di atas, angka Figtree tabular-nums dominan, konteks di bawah.
 */
export function StatCard({
  label,
  value,
  sublabel,
  icon: Icon,
  tone = "neutral",
  href,
  className,
}: {
  label: string;
  value: React.ReactNode;
  sublabel?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  tone?: StatTone;
  href?: string;
  className?: string;
}) {
  const inner = (
    <div
      className={cn(
        // @container: ukuran angka mengikuti lebar kartu sendiri. Selama kartu
        // cukup lebar ukurannya sama seperti sebelumnya; di kartu sempit angka
        // menyusut (maks 11.75% lebar kartu per em) supaya nominal panjang
        // tidak patah di tengah angka. Batas bawah 14px.
        "@container group relative flex h-full min-w-0 flex-col gap-2.5 rounded-2xl border border-border bg-card p-3.5 text-card-foreground shadow-elevation-low transition-all duration-150 sm:gap-3 sm:p-5",
        href &&
          "hover:-translate-y-0.5 hover:border-border-strong hover:shadow-elevation-med",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 truncate text-xs font-medium text-muted-foreground sm:text-[13px]">
          {label}
        </span>
        {Icon ? (
          <span
            className={cn(
              "inline-flex size-7 shrink-0 items-center justify-center rounded-xl sm:size-8",
              ICON_TONE[tone],
            )}
            aria-hidden="true"
          >
            <Icon className="size-3.5 sm:size-4" />
          </span>
        ) : href ? (
          <ChevronRight
            className="size-4 shrink-0 text-muted-foreground/70 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground"
            aria-hidden="true"
          />
        ) : null}
      </div>
      <div className="min-w-0 space-y-1">
        <p className="font-heading text-[max(0.875rem,min(clamp(1.0625rem,4.2vw,1.35rem),11.75cqw))] leading-tight font-semibold tracking-tight whitespace-nowrap tabular-nums sm:text-[max(0.875rem,min(1.5rem,11.75cqw))] xl:text-[max(0.875rem,min(1.625rem,11.75cqw))]">
          {value}
        </p>
        {sublabel && (
          <div className="flex items-start justify-between gap-1.5 text-xs text-muted-foreground">
            <span className="line-clamp-2 leading-snug">{sublabel}</span>
            {href && Icon && (
              <ChevronRight
                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground"
                aria-hidden="true"
              />
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (href) {
    return (
      <Link
        href={href}
        className="block min-w-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {inner}
      </Link>
    );
  }
  return inner;
}
