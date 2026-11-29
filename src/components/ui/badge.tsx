import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Slot } from "radix-ui";

const badgeVariants = cva(
  "group/badge inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-full border border-transparent px-2.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/90",
        secondary:
          "border-border bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        outline:
          "border-border-strong bg-transparent text-foreground [a]:hover:bg-accent",
        ghost: "text-muted-foreground hover:bg-accent hover:text-foreground",
        link: "text-brand-text underline-offset-4 hover:underline",
        /* AstryX semantic & categorical variants (WCAG AA paired light + dark) */
        success:
          "border-status-success-border/75 bg-status-success-bg text-status-success-fg",
        warning:
          "border-status-warning-border/75 bg-status-warning-bg text-status-warning-fg",
        destructive:
          "border-status-error-border/75 bg-status-error-bg text-status-error-fg",
        info: "border-status-info-border/75 bg-status-info-bg text-status-info-fg",
        neutral:
          "border-status-neutral-border/75 bg-status-neutral-bg text-status-neutral-fg",
        orange:
          "border-status-orange-border/75 bg-status-orange-bg text-status-orange-fg",
        purple:
          "border-status-purple-border/75 bg-status-purple-bg text-status-purple-fg",
        teal: "border-status-teal-border/75 bg-status-teal-bg text-status-teal-fg",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

const DOT_COLOR: Record<string, string> = {
  success: "bg-status-success-dot",
  warning: "bg-status-warning-dot",
  destructive: "bg-status-error-dot",
  info: "bg-status-info-dot",
  neutral: "bg-status-neutral-dot",
  orange: "bg-status-orange-dot",
  purple: "bg-status-purple-dot",
  teal: "bg-status-teal-dot",
  default: "bg-primary-foreground",
  secondary: "bg-muted-foreground",
  outline: "bg-muted-foreground",
};

function Badge({
  className,
  variant = "default",
  asChild = false,
  dot = false,
  children,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    asChild?: boolean;
    dot?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "span";

  if (asChild) {
    return (
      <Comp
        data-slot="badge"
        data-variant={variant}
        className={cn(badgeVariants({ variant }), className)}
        {...props}
      >
        {children}
      </Comp>
    );
  }

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            DOT_COLOR[variant ?? "default"] ?? "bg-current",
          )}
        />
      )}
      {children}
    </Comp>
  );
}

export { Badge, badgeVariants };
