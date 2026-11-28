import Link from "next/link";
import {
  Briefcase,
  Calculator,
  ListChecks,
  MessageCircle,
  TrendingUp,
  Users,
} from "lucide-react";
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
  },
  {
    id: "crm",
    title: "CRM",
    description:
      "Kelola leads, peluang, pelanggan, dan pipeline penjualan dalam satu tempat.",
    Icon: Briefcase,
  },
  {
    id: "proyek",
    title: "Proyek",
    description:
      "Rencanakan proyek, tugaskan tugas, dan pantau progres serta timesheet.",
    Icon: ListChecks,
  },
  {
    id: "akuntansi",
    title: "Akuntansi",
    description:
      "Catat jurnal, kelola aset, dan susun laporan keuangan yang rapi.",
    Icon: Calculator,
  },
  {
    id: "chat",
    title: "Chat",
    description:
      "Kolaborasi tim lewat percakapan real-time antar cabang dan departemen.",
    Icon: MessageCircle,
  },
  {
    id: "laporan",
    title: "Laporan",
    description:
      "Pantau kesehatan bisnis lewat ringkasan dan analitik lintas modul.",
    Icon: TrendingUp,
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

/**
 * Landing satu halaman (server component, tanpa JavaScript kecuali
 * TextMorph): hero -> modul -> harga -> tanya jawab -> footer.
 * Seluruh copy berbahasa Indonesia.
 */
export function LandingPage() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-6">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-md bg-primary text-sm font-bold text-primary-foreground">
              OB
            </span>
            <span className="text-lg font-semibold tracking-tight">
              OpenBizCRM
            </span>
          </div>
          <nav aria-label="Navigasi landing" className="hidden items-center gap-6 text-sm text-muted-foreground sm:flex">
            <Link className="transition-colors hover:text-foreground" href="#modul">
              Modul
            </Link>
            <Link className="transition-colors hover:text-foreground" href="#harga">
              Harga
            </Link>
            <Link className="transition-colors hover:text-foreground" href="#faq">
              Tanya Jawab
            </Link>
          </nav>
          <Button asChild>
            <Link href="/login">Masuk</Link>
          </Button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-6">
        <section className="flex flex-col items-center gap-6 py-24 text-center">
          <span className="rounded-full border px-4 py-1 text-sm text-muted-foreground">
            Sumber terbuka · Buatan Indonesia
          </span>
          <h1 className="max-w-2xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
            Kelola <TextMorph words={MORPH_WORDS} /> dalam satu dasbor.
          </h1>
          <p className="max-w-xl text-lg text-muted-foreground">
            OpenBizCRM membantu bisnis Indonesia mengelola karyawan, pelanggan,
            proyek, dan keuangan — dalam satu aplikasi terpadu yang gratis dan
            sumber terbuka.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button asChild size="lg">
              <Link href="/login">Masuk</Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link href="/login">Coba Dashboard</Link>
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            Gratis selamanya, bisa di-host sendiri, tanpa kartu kredit.
          </p>
        </section>

        <section id="modul" className="scroll-mt-20 pb-24">
          <h2 className="mb-2 text-center text-2xl font-semibold tracking-tight">
            Modul
          </h2>
          <p className="mx-auto mb-8 max-w-xl text-center text-muted-foreground">
            Enam modul terpadu yang berbagi satu data karyawan, pelanggan, dan
            transaksi.
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {moduleGroups.map((group) => (
              <div
                key={group.id}
                className="flex flex-col gap-2 rounded-lg border bg-card p-6 text-card-foreground shadow-sm"
              >
                <group.Icon
                  className="size-6 text-muted-foreground"
                  aria-hidden="true"
                />
                <h3 className="text-lg font-semibold">{group.title}</h3>
                <p className="text-sm text-muted-foreground">
                  {group.description}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section id="harga" className="scroll-mt-20 pb-24">
          <h2 className="mb-2 text-center text-2xl font-semibold tracking-tight">
            Harga
          </h2>
          <p className="mx-auto mb-8 max-w-xl text-center text-muted-foreground">
            Satu-satunya biaya adalah server Anda sendiri. Bandingkan dengan
            langganan proprietary.
          </p>
          <div className="mx-auto max-w-3xl overflow-x-auto rounded-lg border">
            <table className="w-full caption-bottom text-sm">
              <caption className="px-4 py-3 text-left text-xs text-muted-foreground">
                Perbandingan berdasarkan informasi publik per Oktober 2026 dan
                dapat berubah sewaktu-waktu.
              </caption>
              <thead>
                <tr className="border-b bg-muted/50">
                  <th scope="col" className="px-4 py-3 text-left font-medium">
                    Perbandingan
                  </th>
                  <th scope="col" className="px-4 py-3 text-left font-semibold">
                    OpenBizCRM
                  </th>
                  <th scope="col" className="px-4 py-3 text-left font-medium text-muted-foreground">
                    Kolabo
                  </th>
                </tr>
              </thead>
              <tbody>
                {pricingRows.map((row) => (
                  <tr key={row.feature} className="border-b last:border-0">
                    <th scope="row" className="px-4 py-3 text-left font-normal text-muted-foreground">
                      {row.feature}
                    </th>
                    <td className="px-4 py-3 font-medium">{row.openbiz}</td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {row.competitor}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-8 flex justify-center">
            <Button asChild size="lg">
              <Link href="/login">Mulai Gratis</Link>
            </Button>
          </div>
        </section>

        <section id="faq" className="mx-auto w-full max-w-3xl scroll-mt-20 pb-24">
          <h2 className="mb-2 text-center text-2xl font-semibold tracking-tight">
            Tanya Jawab
          </h2>
          <p className="mx-auto mb-8 max-w-xl text-center text-muted-foreground">
            Hal yang paling sering ditanyakan tentang OpenBizCRM.
          </p>
          <div className="flex flex-col gap-3">
            {faqs.map((faq) => (
              <details
                key={faq.q}
                className="group rounded-lg border bg-card px-5 py-4 text-card-foreground shadow-sm"
              >
                <summary className="cursor-pointer font-medium marker:text-muted-foreground">
                  {faq.q}
                </summary>
                <p className="mt-2 text-sm text-muted-foreground">{faq.a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center gap-4 px-6 py-8 text-center text-sm text-muted-foreground">
          <nav aria-label="Navigasi footer" className="flex items-center gap-6">
            <Link className="transition-colors hover:text-foreground" href="#modul">
              Modul
            </Link>
            <Link className="transition-colors hover:text-foreground" href="#harga">
              Harga
            </Link>
            <Link className="transition-colors hover:text-foreground" href="#faq">
              Tanya Jawab
            </Link>
            <Link className="transition-colors hover:text-foreground" href="/login">
              Masuk
            </Link>
          </nav>
          <p className="max-w-2xl text-xs">
            OpenBizCRM adalah proyek sumber terbuka independen dan tidak
            terafiliasi dengan, didukung, atau disponsori oleh Kolabo maupun
            Langit Solutions. Nama dan harga pembanding merujuk pada informasi
            publik dan dapat berubah.
          </p>
          <p>© {CURRENT_YEAR} OpenBizCRM — Sumber terbuka, lisensi MIT.</p>
        </div>
      </footer>
    </div>
  );
}
