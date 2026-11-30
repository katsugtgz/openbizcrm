import { ChevronDown } from "lucide-react";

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

/** FAQ pada <details> natif — tertutup default, dibuka tanpa JavaScript. */
export function LandingFaq() {
  return (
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
  );
}
