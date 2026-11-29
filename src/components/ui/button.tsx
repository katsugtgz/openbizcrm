import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Slot } from "radix-ui";

const buttonVariants = cva(
  "group/button inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent text-sm font-medium whitespace-nowrap transition-all duration-150 outline-none select-none active:scale-[0.985] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background in-data-[slot=dialog-content]:focus-visible:ring-offset-popover disabled:pointer-events-none disabled:cursor-not-allowed aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/30 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-2xs hover:bg-primary/90 disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:shadow-none",
        brand:
          "bg-brand text-brand-foreground shadow-2xs hover:bg-brand/90 disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:shadow-none",
        outline:
          "border-border-strong bg-card text-foreground shadow-2xs hover:bg-accent/70 hover:text-foreground aria-expanded:bg-accent/70 disabled:opacity-55",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80 aria-expanded:bg-secondary disabled:opacity-55",
        ghost:
          "text-foreground hover:bg-accent/80 hover:text-accent-foreground aria-expanded:bg-accent/80 disabled:opacity-50",
        destructive:
          "border-status-error-border/70 bg-status-error-bg text-status-error-fg hover:brightness-95 focus-visible:ring-destructive disabled:opacity-55 dark:hover:brightness-110",
        link: "text-brand-text underline-offset-4 hover:underline active:scale-100 disabled:opacity-50",
      },
      size: {
        default:
          "h-10 gap-1.5 px-3.5 sm:h-9 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-9 gap-1 rounded-md px-2.5 text-xs sm:h-7 sm:px-2 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-10 gap-1.5 rounded-lg px-3 text-[13px] sm:h-8 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-11 gap-2 rounded-xl px-5 text-sm sm:h-10 has-data-[icon=inline-end]:pr-4 has-data-[icon=inline-start]:pl-4",
        icon: "size-10 sm:size-9",
        "icon-xs":
          "size-9 rounded-md sm:size-7 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-10 rounded-lg sm:size-8",
        "icon-lg": "size-11 rounded-xl sm:size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
