import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { LandingNavLink } from "./landing-nav-link";

/** Bar sticky translucent: brand, nav anchor, toggle tema, dan tombol Masuk. */
export function LandingHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/80 backdrop-blur-md">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-5 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2.5 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <BrandMark size="md" />
          <span className="font-heading text-base font-semibold tracking-tight text-foreground">
            OpenBizCRM
          </span>
        </Link>

        <nav
          aria-label="Navigasi landing"
          className="hidden items-center gap-6 text-sm font-medium text-muted-foreground sm:flex"
        >
          <LandingNavLink href="#modul">Modul</LandingNavLink>
          <LandingNavLink href="#harga">Harga</LandingNavLink>
          <LandingNavLink href="#faq">Tanya Jawab</LandingNavLink>
        </nav>

        <div className="flex items-center gap-2">
          <ThemeToggle />
          <Button asChild variant="outline" className="rounded-full px-5">
            <Link href="/login">Masuk</Link>
          </Button>
        </div>
      </div>
    </header>
  );
}
