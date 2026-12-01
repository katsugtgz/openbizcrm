import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";

export interface NativeSelectProps extends React.ComponentProps<"select"> {
  wrapperClassName?: string;
}

/**
 * Native `<select>` bertoken AstryX (selaras dengan `Input` & `SelectTrigger`):
 * tinggi 40px pada mobile (`h-10 sm:h-9`), border WCAG 1.4.11 (`>=3:1`),
 * focus ring solid `focus-visible:ring-2 focus-visible:ring-ring`, dan ikon chevron.
 */
function NativeSelect({
  className,
  wrapperClassName,
  children,
  ...props
}: NativeSelectProps) {
  return (
    <div className={cn("relative w-full", wrapperClassName)}>
      <select
        data-slot="native-select"
        className={cn(
          "h-10 w-full min-w-0 appearance-none rounded-lg border border-input bg-card py-1.5 pr-9 pl-3 text-base text-foreground shadow-2xs md:text-sm outline-none transition-[color,box-shadow,border-color] duration-150 hover:border-foreground/45 focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background in-data-[slot=dialog-content]:focus-visible:ring-offset-popover disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive sm:h-9 dark:bg-card/80 [&_option]:bg-popover [&_option]:text-popover-foreground",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}

export { NativeSelect };
