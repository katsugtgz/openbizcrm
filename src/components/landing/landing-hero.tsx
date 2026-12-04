import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LandingProductPreview } from "./landing-product-preview";
import { TextMorph } from "./text-morph";

const MORPH_WORDS = ["karyawan", "pelanggan", "proyek", "keuangan", "tim"];

/** Hero dengan ambient glow ala AstryX: headline text-morph, CTA, pratinjau produk. */
export function LandingHero() {
  return (
    <section className="astryx-hero-glow">
      <div className="mx-auto flex w-full max-w-6xl flex-col items-center px-5 pt-10 pb-24 text-center sm:px-6 sm:pt-12 sm:pb-28">
        <span className="inline-flex items-center gap-2 rounded-full border border-border bg-card/90 px-4 py-1.5 text-xs font-medium text-muted-foreground shadow-elevation-low backdrop-blur-xs">
          <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
          Sumber terbuka · Buatan Indonesia
        </span>

        <h1 className="mt-5 max-w-3xl font-heading text-4xl font-bold tracking-[-0.03em] text-balance text-foreground sm:text-5xl lg:text-[54px] lg:leading-[1.08]">
          Kelola{" "}
          <span className="text-brand-text">
            <TextMorph words={MORPH_WORDS} />
          </span>{" "}
          dalam satu dasbor.
        </h1>

        <p className="mt-4 max-w-2xl text-base leading-relaxed text-balance text-muted-foreground sm:text-[17px]">
          OpenBizCRM membantu bisnis Indonesia mengelola karyawan, pelanggan,
          proyek, dan keuangan — dalam satu aplikasi terpadu yang gratis dan
          sumber terbuka.
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Button asChild size="lg" className="rounded-full px-7">
            <Link href="/login">
              Coba Dashboard
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </Button>
          <Button
            asChild
            size="lg"
            variant="outline"
            className="rounded-full bg-card/90 px-7"
          >
            {/* <a> asli, bukan next/link: alasan sama dengan LandingNavLink
                (klik hash yang sudah ada di URL harus tetap menggulir). */}
            <a href="#modul">Jelajahi Modul</a>
          </Button>
        </div>

        <p className="mt-3.5 text-xs text-muted-foreground sm:text-sm">
          Gratis selamanya, bisa di-host sendiri, tanpa kartu kredit.
        </p>

        <LandingProductPreview />
      </div>
    </section>
  );
}
