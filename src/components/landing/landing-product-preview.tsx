import { Badge } from "@/components/ui/badge";

const PREVIEW_METRICS = [
  { label: "Karyawan Hadir", value: "42 / 44", meta: "95,4% tepat waktu" },
  { label: "Pipeline CRM", value: "Rp185 jt", meta: "12 deal aktif" },
  { label: "Laba Bersih MTD", value: "Rp64,2 jt", meta: "+14,8% bulan ini" },
  { label: "Proyek Berjalan", value: "8", meta: "3 mendekati selesai" },
] as const;

const PREVIEW_ROWS = [
  {
    title: "PT Nusantara Digital",
    module: "CRM · Proposal",
    amount: "Rp75.000.000",
    status: "Aktif",
    variant: "info" as const,
  },
  {
    title: "Payroll November 2026",
    module: "HRM · Penggajian",
    amount: "Rp48.500.000",
    status: "Final",
    variant: "success" as const,
  },
  {
    title: "INV-2026-0041 · PT Sinar Karya",
    module: "Faktur · AR",
    amount: "Rp24.000.000",
    status: "Lunas",
    variant: "success" as const,
  },
] as const;

/**
 * Pratinjau UI produk (pure semantic HTML/CSS): tiruan dasbor statis di bawah
 * CTA hero — metrik, komposisi pipeline, dan aktivitas lintas modul.
 */
export function LandingProductPreview() {
  return (
    <div
      aria-hidden="true"
      className="mt-8 w-full max-w-5xl rounded-3xl border border-border bg-card/95 p-2.5 text-left shadow-elevation-high sm:p-3.5"
    >
      {/* Decorative, so hidden from assistive tech: every figure is fabricated
          and nothing is interactive, which would leave screen readers with a
          stream of meaningless numbers. The hero heading and paragraph carry
          the real description. */}
      <div className="overflow-hidden rounded-2xl border border-border bg-background">
        {/* Window bar */}
        <div className="flex items-center justify-between gap-2 border-b border-border bg-card px-3 py-2.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <span className="hidden size-2.5 shrink-0 rounded-full bg-border-strong sm:inline-block" />
            <span className="hidden size-2.5 shrink-0 rounded-full bg-border-strong sm:inline-block" />
            <span className="hidden size-2.5 shrink-0 rounded-full bg-border-strong sm:inline-block" />
            <span className="truncate font-mono text-xs text-muted-foreground sm:ml-2">
              app.openbizcrm.id
              <span className="hidden sm:inline"> / dashboard</span>
            </span>
          </div>
          <Badge variant="info" dot className="shrink-0">
            PT Contoh Sejahtera
          </Badge>
        </div>

        {/* Preview content */}
        <div className="grid gap-3.5 p-4 sm:p-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {PREVIEW_METRICS.map((m) => (
              <div
                key={m.label}
                className="rounded-xl border border-border bg-card p-3.5 shadow-elevation-low"
              >
                <p className="text-xs font-medium text-muted-foreground">
                  {m.label}
                </p>
                <p className="mt-1 font-heading text-lg font-semibold tracking-tight tabular-nums text-foreground sm:text-xl">
                  {m.value}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">{m.meta}</p>
              </div>
            ))}
          </div>

          {/* AstryX-style segmented bar + recent rows */}
          <div className="grid gap-3 lg:grid-cols-[1.15fr_1.85fr]">
            <div className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-elevation-low">
              <div>
                <p className="text-xs font-semibold text-foreground">
                  Komposisi Pipeline CRM
                </p>
                <p className="text-xs text-muted-foreground">
                  Distribusi nilai peluang aktif lintas tahap
                </p>
              </div>
              <div>
                <p className="font-heading text-2xl font-bold tracking-tight tabular-nums text-foreground">
                  Rp185.000.000
                </p>
                <p className="text-xs text-muted-foreground">
                  12 peluang aktif bulan berjalan
                </p>
              </div>
              <div className="space-y-2">
                <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted">
                  <span
                    className="h-full rounded-l-full bg-chart-3"
                    style={{ width: "20%" }}
                  />
                  <span
                    className="h-full bg-chart-1"
                    style={{ width: "38%" }}
                  />
                  <span
                    className="h-full bg-chart-4"
                    style={{ width: "26%" }}
                  />
                  <span
                    className="h-full rounded-r-full bg-chart-2"
                    style={{ width: "16%" }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-chart-3" />
                    Kualifikasi 20%
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-chart-1" />
                    Proposal 38%
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-chart-4" />
                    Negosiasi 26%
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-chart-2" />
                    Menang 16%
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-4 shadow-elevation-low">
              <p className="mb-2.5 text-xs font-semibold text-foreground">
                Aktivitas Lintas Modul
              </p>
              <div className="divide-y divide-border">
                {PREVIEW_ROWS.map((row) => (
                  <div
                    key={row.title}
                    className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-foreground">
                        {row.title}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {row.module}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5">
                      <span className="hidden text-xs font-semibold tabular-nums text-foreground sm:inline">
                        {row.amount}
                      </span>
                      <Badge variant={row.variant} dot>
                        {row.status}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
