import * as React from "react";
import { cn } from "cn";

/**
 * Mark geometris OpenBizCRM — terinspirasi dari aksen kobalt AstryX
 * untuk identitas visual yang tegas pada mode terang maupun gelap.
 */
export function BrandMark({
  size = "md",
  className,
}: {
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const dims =
    size === "sm"
      ? "size-7 rounded-lg"
      : size === "lg"
        ? "size-11 rounded-2xl"
        : "size-8 rounded-xl";

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center bg-brand text-brand-foreground shadow-xs",
        dims,
        className,
      )}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={size === "lg" ? "size-6" : "size-4"}
      >
        <rect
          x="3.5"
          y="3.5"
          width="7.5"
          height="7.5"
          rx="2.2"
          fill="currentColor"
        />
        <rect
          x="13"
          y="3.5"
          width="7.5"
          height="7.5"
          rx="3.75"
          fill="currentColor"
          fillOpacity="0.65"
        />
        <rect
          x="3.5"
          y="13"
          width="7.5"
          height="7.5"
          rx="3.75"
          fill="currentColor"
          fillOpacity="0.65"
        />
        <rect
          x="13"
          y="13"
          width="7.5"
          height="7.5"
          rx="2.2"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}
