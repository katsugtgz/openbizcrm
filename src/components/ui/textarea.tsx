import * as React from "react";
import { cn } from "cn";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-20 w-full rounded-lg border border-input bg-card px-3 py-2 text-base text-foreground shadow-2xs md:text-sm transition-colors duration-150 outline-none placeholder:text-muted-foreground hover:border-foreground/45 focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background in-data-[slot=dialog-content]:focus-visible:ring-offset-popover disabled:cursor-not-allowed disabled:bg-muted/60 disabled:opacity-60 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive dark:bg-card/80",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
