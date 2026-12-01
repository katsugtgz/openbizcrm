import { LandingFaq } from "./landing-faq";
import { LandingFooter } from "./landing-footer";
import { LandingHeader } from "./landing-header";
import { LandingHero } from "./landing-hero";
import { LandingModules } from "./landing-modules";
import { LandingPricing } from "./landing-pricing";

/**
 * Landing satu halaman terinspirasi desain AstryX:
 * sticky translucent bar -> hero + pratinjau produk -> modul -> harga -> FAQ -> footer.
 */
export function LandingPage() {
  return (
    <div className="flex flex-1 flex-col bg-background">
      <a
        href="#landing-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:rounded-lg focus:bg-primary focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground focus:shadow-elevation-med"
      >
        Langsung ke konten utama
      </a>

      <LandingHeader />

      {/* scroll-mt-20: target skip link tidak tertutup header sticky. */}
      <main
        id="landing-main"
        tabIndex={-1}
        className="flex-1 scroll-mt-20 outline-none"
      >
        <LandingHero />
        <LandingModules />
        <LandingPricing />
        <LandingFaq />
      </main>

      <LandingFooter />
    </div>
  );
}
