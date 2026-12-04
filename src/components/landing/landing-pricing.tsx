import Link from "next/link";
import { ArrowRight, Check, Minus } from "lucide-react";
import { Button } from "@/components/ui/button";

const pricingRows = [
  {
    feature: "Harga",
    openbiz: "Rp0, gratis selamanya",
    // <wbr>: boleh patah setelah garis miring, jadi tabel muat di layar 360px.
    competitor: (
      <>
        Flat Rp500rb/
        <wbr />
        bulan
      </>
    ),
  },
  {
    feature: "Lisensi",
    openbiz: "Sumber terbuka (MIT)",
    competitor: "Proprietari",
  },
  {
    feature: "Host di server sendiri",
    openbiz: "Ya",
    competitor: "Tidak",
  },
  {
    feature: "Modul HRM, CRM, proyek, dan akuntansi",
    openbiz: "Semua termasuk",
    competitor: "Sesuai paket langganan",
  },
];

/** Tabel perbandingan OpenBizCRM vs langganan proprietari + CTA Mulai Gratis. */
export function LandingPricing() {
  return (
    <section
      id="harga"
      className="mx-auto w-full max-w-6xl scroll-mt-20 px-5 pb-16 sm:px-6 sm:pb-20"
    >
      <div className="mx-auto max-w-xl text-center">
        <p className="text-xs font-semibold tracking-wider text-brand-text uppercase">
          Transparan &amp; Terbuka
        </p>
        <h2 className="mt-2 font-heading text-3xl font-bold tracking-tight text-foreground">
          Harga
        </h2>
        <p className="mt-2.5 text-sm leading-relaxed text-balance text-muted-foreground sm:text-base">
          Satu-satunya biaya adalah server Anda sendiri. Bandingkan dengan
          langganan proprietari.
        </p>
      </div>

      <div className="mx-auto mt-10 max-w-3xl overflow-hidden rounded-2xl border border-border bg-card shadow-elevation-low">
        <div className="overflow-x-auto">
          <table className="w-full caption-bottom text-sm">
            <caption className="border-t border-border bg-muted/30 px-5 py-3 text-left text-xs text-muted-foreground">
              Perbandingan berdasarkan informasi publik per Oktober 2026 dan
              dapat berubah sewaktu-waktu.
            </caption>
            <thead>
              <tr className="border-b border-border bg-muted/45 dark:bg-white/[0.04]">
                <th
                  scope="col"
                  className="px-2 py-3 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase sm:px-5 sm:py-3.5"
                >
                  Perbandingan
                </th>
                <th
                  scope="col"
                  className="bg-brand-muted/55 px-2 py-3 text-left text-xs font-semibold tracking-wide text-brand-muted-foreground uppercase sm:px-5 sm:py-3.5"
                >
                  <span className="inline-flex items-center gap-1.5 sm:gap-2">
                    <span
                      className="size-2 shrink-0 rounded-full bg-brand"
                      aria-hidden="true"
                    />
                    OpenBizCRM
                  </span>
                </th>
                <th
                  scope="col"
                  className="px-2 py-3 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase sm:px-5 sm:py-3.5"
                >
                  Kolabo
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {pricingRows.map((row) => (
                <tr key={row.feature}>
                  <th
                    scope="row"
                    className="px-2 py-3 text-left text-[13px] font-medium text-foreground sm:px-5 sm:py-3.5 sm:text-sm"
                  >
                    {row.feature}
                  </th>
                  <td className="bg-brand-muted/25 px-2 py-3 text-[13px] font-semibold text-foreground sm:px-5 sm:py-3.5 sm:text-sm">
                    <span className="inline-flex items-center gap-1.5 sm:gap-2">
                      <Check
                        className="size-4 shrink-0 text-status-success-dot"
                        aria-hidden="true"
                      />
                      {row.openbiz}
                    </span>
                  </td>
                  <td className="px-2 py-3 text-[13px] text-muted-foreground sm:px-5 sm:py-3.5 sm:text-sm">
                    <span className="inline-flex items-center gap-1.5 sm:gap-2">
                      <Minus
                        className="size-3.5 shrink-0 text-muted-foreground/60"
                        aria-hidden="true"
                      />
                      {row.competitor}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="mt-8 flex justify-center">
        <Button asChild size="lg" className="rounded-full px-7">
          <Link href="/login">
            Mulai Gratis
            <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </Button>
      </div>
    </section>
  );
}
