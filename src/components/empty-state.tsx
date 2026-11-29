import * as React from "react";
import { cn } from "cn";

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-border-strong/70 bg-muted/25 px-6 py-10 text-center",
        className,
      )}
    >
      {Icon && (
        <span
          className="mb-3 inline-flex size-11 items-center justify-center rounded-2xl border border-border bg-card text-muted-foreground shadow-elevation-low"
          aria-hidden="true"
        >
          <Icon className="size-5" />
        </span>
      )}
      <p className="font-heading text-sm font-semibold text-foreground">
        {title}
      </p>
      {description && (
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-balance text-muted-foreground">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
