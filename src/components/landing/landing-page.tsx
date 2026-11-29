import Link from "next/link";
import {
  ArrowRight,
  Briefcase,
  Calculator,
  Check,
  ChevronDown,
  ListChecks,
  MessageCircle,
  Minus,
  ShieldCheck,
  TrendingUp,
  Users,
} from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TextMorph } from "./text-morph";

// Computed once at module evaluation (build time) — safe for static prerender.
const CURRENT_YEAR = new Date().getFullYear();

const MORPH_WORDS = ["karyawan", "pelanggan", "proyek", "keuangan", "tim"];

const moduleGroups = [
  {
    id: "hrm",
    title: "HRM",
    description:
      "Kelola karyawan, absensi, cuti, payroll, dan penilaian kinerja tim Anda.",
    Icon: Users,
    tone: "bg-status-info-bg text-status-info-fg border-status-info-border/70",
    tags: ["Presensi GPS", "Payroll & THR", "Cuti"],
  },
  {
    id: "crm",
    title: "CRM",
    description:
      "Kelola leads, peluang, pelanggan, dan pipeline penjualan dalam satu tempat.",
    Icon: Briefcase,
    tone: "bg-status-purple-bg text-status-purple-fg border-status-purple-border/70",
    tags: ["Pipeline Kanban", "Perusahaan", "Kontak"],
  },
  {
    id: "proyek",
    title: "Proyek",
    description:
      "Rencanakan proyek, tugaskan tugas, dan pantau progres serta timesheet.",
    Icon: ListChecks,
    tone: "bg-status-orange-bg text-status-orange-fg border-status-orange-border/70",
    tags: ["Kanban & Gantt", "Timesheet", "Harian"],
  },
  {
    id: "akuntansi",
    title: "Akuntansi",
    description:
      "Catat jurnal, kelola aset, dan susun laporan keuangan yang rapi.",
    Icon: Calculator,
    tone: "bg-status-success-bg text-status-success-fg border-status-success-border/70",
    tags: ["Double-Entry", "Faktur & POS", "Anggaran"],
  },
  {
    id: "chat",
    title: "Obrolan",
    description:
      "Kolaborasi tim lewat percakapan real-time antar cabang dan departemen.",
    Icon: MessageCircle,
    tone: "bg-status-teal-bg text-status-teal-fg border-status-teal-border/70",
    tags: ["Grup & Direct", "Voice Note", "Pengumuman"],
  },
  {
    id: "laporan",
    title: "Laporan",
    description:
      "Pantau kesehatan bisnis lewat ringkasan dan analitik lintas modul.",
    Icon: TrendingUp,
    tone: "bg-status-warning-bg text-status-warning-fg border-status-warning-border/70",
    tags: ["Laba Rugi", "Ringkasan KPI", "Audit"],
  },
];

const pricingRows = [
  {
    feature: "Harga",
    openbiz: "Rp0, gratis selamanya",
    competitor: "Flat Rp500rb/bulan",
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

const faqs = [
  {
    q: "Apakah OpenBizCRM gratis?",
    a: "Ya. Kode sumbernya terbuka dengan lisensi MIT: Anda bebas memakai, mengubah, dan meng-host-nya sendiri tanpa biaya lisensi.",
  },
  {
    q: "Apakah OpenBizCRM terafiliasi dengan Kolabo?",
    a: "Tidak. OpenBizCRM adalah proyek independen yang tidak terafiliasi dengan, didukung, atau disponsori oleh Kolabo maupun Langit Solutions.",
  },
  {
    q: "Di mana data saya disimpan?",
    a: "Anda yang menentukan. Host di server atau VPS sendiri agar data tetap di tangan Anda, tanpa pengiriman data ke pihak ketiga di luar konfigurasi Anda.",
  },
  {
    q: "Modul apa saja yang tersedia?",
    a: "HRM (karyawan, presensi, cuti, penggajian), CRM, proyek dan timesheet, akuntansi, chat tim, serta laporan lintas modul.",
  },
  {
    q: "Bagaimana cara mulai mencoba?",
    a: "Masuk dengan akun Anda, lalu jelajahi dasbor: buat data karyawan, tambah peluang penjualan, atau catat jurnal pertama Anda.",
  },
];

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

const NAV_LINK_CLASS =
  "rounded-md px-1.5 py-1 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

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
            <Link className={NAV_LINK_CLASS} href="#modul">
              Modul
            </Link>
            <Link className={NAV_LINK_CLASS} href="#harga">
              Harga
            </Link>
            <Link className={NAV_LINK_CLASS} href="#faq">
              Tanya Jawab
            </Link>
          </nav>

          <div className="flex items-center gap-2">
            <ThemeToggle />
            <Button
              asChild
              variant="outline"
              className="rounded-full px-5"
            >
              <Link href="/login">Masuk</Link>
            </Button>
          </div>
        </div>
      </header>

      <main id="landing-main" tabIndex={-1} className="flex-1 outline-none">
        {/* Hero section dengan ambient glow ala AstryX */}
        <section className="astryx-hero-glow">
          <div className="mx-auto flex w-full max-w-6xl flex-col items-center px-5 pt-10 pb-24 text-center sm:px-6 sm:pt-12 sm:pb-28">
            <span className="inline-flex items-center gap-2 rounded-full border border-border bg-card/90 px-4 py-1.5 text-xs font-medium text-muted-foreground shadow-elevation-low backdrop-blur-xs">
              <span
                className="size-1.5 rounded-full bg-brand"
                aria-hidden="true"
              />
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
                <Link href="#modul">Jelajahi Modul</Link>
              </Button>
            </div>

            <p className="mt-3.5 text-xs text-muted-foreground sm:text-sm">
              Gratis selamanya, bisa di-host sendiri, tanpa kartu kredit.
            </p>

            {/* Pratinjau UI produk (pure semantic HTML/CSS) */}
            <div
              aria-label="Pratinjau antarmuka OpenBizCRM"
              className="mt-8 w-full max-w-5xl rounded-3xl border border-border bg-card/95 p-2.5 text-left shadow-elevation-high sm:p-3.5"
            >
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
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {m.meta}
                        </p>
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
          </div>
        </section>

        {/* Modul section */}
        <section
          id="modul"
          className="mx-auto w-full max-w-6xl scroll-mt-20 px-5 py-16 sm:px-6 sm:py-20"
        >
          <div className="mx-auto max-w-xl text-center">
            <p className="text-xs font-semibold tracking-wider text-brand-text uppercase">
              Platform Terpadu
            </p>
            <h2 className="mt-2 font-heading text-3xl font-bold tracking-tight text-foreground">
              Modul
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground sm:text-base">
              Enam modul terpadu yang berbagi satu data karyawan, pelanggan, dan
              transaksi.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {moduleGroups.map((group) => (
              <div
                key={group.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-elevation-low"
              >
                <div className="space-y-3">
                  <span
                    className={`inline-flex size-10 items-center justify-center rounded-xl border ${group.tone}`}
                  >
                    <group.Icon className="size-5" aria-hidden="true" />
                  </span>
                  <div className="space-y-1.5">
                    <h3 className="font-heading text-lg font-semibold text-foreground">
                      {group.title}
                    </h3>
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      {group.description}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {group.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Harga section */}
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
                      className="px-3 py-3 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase sm:px-5 sm:py-3.5"
                    >
                      Perbandingan
                    </th>
                    <th
                      scope="col"
                      className="bg-brand-muted/55 px-3 py-3 text-left text-xs font-semibold tracking-wide text-brand-muted-foreground uppercase sm:px-5 sm:py-3.5"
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
                      className="px-3 py-3 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase sm:px-5 sm:py-3.5"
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
                        className="px-3 py-3 text-left text-[13px] font-medium text-foreground sm:px-5 sm:py-3.5 sm:text-sm"
                      >
                        {row.feature}
                      </th>
                      <td className="bg-brand-muted/25 px-3 py-3 text-[13px] font-semibold text-foreground sm:px-5 sm:py-3.5 sm:text-sm">
                        <span className="inline-flex items-center gap-1.5 sm:gap-2">
                          <Check
                            className="size-4 shrink-0 text-status-success-dot"
                            aria-hidden="true"
                          />
                          {row.openbiz}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[13px] text-muted-foreground sm:px-5 sm:py-3.5 sm:text-sm">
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

        {/* FAQ section */}
        <section
          id="faq"
          className="mx-auto w-full max-w-3xl scroll-mt-20 px-5 pb-20 sm:px-6"
        >
          <div className="text-center">
            <p className="text-xs font-semibold tracking-wider text-brand-text uppercase">
              Informasi
            </p>
            <h2 className="mt-2 font-heading text-3xl font-bold tracking-tight text-foreground">
              Tanya Jawab
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground sm:text-base">
              Hal yang paling sering ditanyakan tentang OpenBizCRM.
            </p>
          </div>

          <div className="mt-10 flex flex-col gap-3">
            {faqs.map((faq) => (
              <details
                key={faq.q}
                className="group rounded-2xl border border-border bg-card px-5 py-4 text-card-foreground shadow-elevation-low transition-colors hover:border-border-strong"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-lg font-heading text-[15px] font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card [&::-webkit-details-marker]:hidden">
                  <span>{faq.q}</span>
                  <ChevronDown
                    className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180"
                    aria-hidden="true"
                  />
                </summary>
                <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                  {faq.a}
                </p>
              </details>
            ))}
          </div>
        </section>
      </main>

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
            <Link className={NAV_LINK_CLASS} href="#modul">
              Modul
            </Link>
            <Link className={NAV_LINK_CLASS} href="#harga">
              Harga
            </Link>
            <Link className={NAV_LINK_CLASS} href="#faq">
              Tanya Jawab
            </Link>
            <Link className={NAV_LINK_CLASS} href="/login">
              Masuk
            </Link>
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
    </div>
  );
}
