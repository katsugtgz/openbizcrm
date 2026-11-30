import { ShieldCheck } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { LandingNavLink } from "./landing-nav-link";

// Computed once at module evaluation (build time) — safe for static prerender.
const CURRENT_YEAR = new Date().getFullYear();

/** Footer: brand, nav, disclaimer non-afiliasi, dan lisensi MIT. */
export function LandingFooter() {
  return (
    <footer className="border-t border-border bg-card/70">
      <div className="mx-auto flex w-full max-w-6xl flex-col items-center gap-5 px-5 py-10 text-center text-sm text-muted-foreground sm:px-6">
        <div className="flex items-center gap-2.5">
          <BrandMark size="sm" />
          <span className="font-heading text-sm font-semibold text-foreground">
            OpenBizCRM
          </span>
        </div>

        <nav
          aria-label="Navigasi footer"
          className="flex flex-wrap items-center justify-center gap-5 text-xs font-medium"
        >
          <LandingNavLink href="#modul">Modul</LandingNavLink>
          <LandingNavLink href="#harga">Harga</LandingNavLink>
          <LandingNavLink href="#faq">Tanya Jawab</LandingNavLink>
          <LandingNavLink href="/login">Masuk</LandingNavLink>
        </nav>

        <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
          OpenBizCRM adalah proyek sumber terbuka independen dan tidak
          terafiliasi dengan, didukung, atau disponsori oleh Kolabo maupun
          Langit Solutions. Nama dan harga pembanding merujuk pada informasi
          publik dan dapat berubah.
        </p>

        <p className="inline-flex items-center gap-1.5 text-xs">
          <ShieldCheck
            className="size-3.5 text-brand-text"
            aria-hidden="true"
          />
          © {CURRENT_YEAR} OpenBizCRM — Sumber terbuka, lisensi MIT.
        </p>
      </div>
    </footer>
  );
}
