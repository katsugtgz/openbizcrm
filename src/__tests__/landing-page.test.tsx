import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { setFakeUser } from "@/lib/auth/fake";

/**
 * Characterization test for the landing page. The seam is the rendered `/`
 * route as a visitor sees it: skip link, header nav, hero, product preview,
 * module grid, pricing table, FAQ and footer disclaimer. It pins the markup
 * while the page is split into section components.
 */

async function renderLanding() {
  setFakeUser(null);
  const { default: Home } = await import("@/app/page");
  // Async server component: call and await, then render the element.
  return render(await Home());
}

function section(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`section #${id} missing`);
  return el;
}

// [judul, deskripsi, ...tag] per kartu modul, urutan tampil.
const MODULES = [
  [
    "HRM",
    "Kelola karyawan, absensi, cuti, payroll, dan penilaian kinerja tim Anda.",
    "Presensi GPS",
    "Payroll & THR",
    "Cuti",
  ],
  [
    "CRM",
    "Kelola leads, peluang, pelanggan, dan pipeline penjualan dalam satu tempat.",
    "Pipeline Kanban",
    "Perusahaan",
    "Kontak",
  ],
  [
    "Proyek",
    "Rencanakan proyek, tugaskan tugas, dan pantau progres serta timesheet.",
    "Kanban & Gantt",
    "Timesheet",
    "Harian",
  ],
  [
    "Akuntansi",
    "Catat jurnal, kelola aset, dan susun laporan keuangan yang rapi.",
    "Double-Entry",
    "Faktur & POS",
    "Anggaran",
  ],
  [
    "Obrolan",
    "Kolaborasi tim lewat percakapan real-time antar cabang dan departemen.",
    "Grup & Direct",
    "Voice Note",
    "Pengumuman",
  ],
  [
    "Laporan",
    "Pantau kesehatan bisnis lewat ringkasan dan analitik lintas modul.",
    "Laba Rugi",
    "Ringkasan KPI",
    "Audit",
  ],
];

describe("landing page", () => {
  it("renders skip link, header brand, nav anchors and Masuk in document order", async () => {
    await renderLanding();

    const skip = screen.getByRole("link", {
      name: "Langsung ke konten utama",
    });
    expect(skip).toHaveAttribute("href", "#landing-main");
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "landing-main");
    expect(main).toHaveAttribute("tabindex", "-1");

    // a(skip) -> header -> main -> footer, satu induk.
    expect(
      Array.from(main.parentElement?.children ?? [], (el) => el.tagName),
    ).toEqual(["A", "HEADER", "MAIN", "FOOTER"]);
    // Hero tanpa id, lalu tiga section ber-anchor.
    expect(Array.from(main.children, (el) => el.id)).toEqual([
      "",
      "modul",
      "harga",
      "faq",
    ]);

    const header = screen.getByRole("banner");
    expect(
      within(header).getByRole("link", { name: "OpenBizCRM" }),
    ).toHaveAttribute("href", "/");
    const nav = within(header).getByRole("navigation", {
      name: "Navigasi landing",
    });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => [a.textContent, a.getAttribute("href")]),
    ).toEqual([
      ["Modul", "#modul"],
      ["Harga", "#harga"],
      ["Tanya Jawab", "#faq"],
    ]);
    expect(within(header).getByRole("link", { name: "Masuk" })).toHaveAttribute(
      "href",
      "/login",
    );
    expect(
      within(header).getByRole("button", { name: "Ganti tema tampilan" }),
    ).toBeInTheDocument();
  }, 15_000);

  it("renders the hero headline, CTAs and the product preview", async () => {
    await renderLanding();

    expect(
      screen.getByText("Sumber terbuka · Buatan Indonesia"),
    ).toBeInTheDocument();
    // Kata pertama animasi text-morph (berputar tiap 2,8 dtk).
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      /^Kelola\s+(karyawan|pelanggan|proyek|keuangan|tim)\s+dalam satu dasbor\.$/,
    );
    expect(
      screen.getByText(
        "OpenBizCRM membantu bisnis Indonesia mengelola karyawan, pelanggan, proyek, dan keuangan — dalam satu aplikasi terpadu yang gratis dan sumber terbuka.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Coba Dashboard" }),
    ).toHaveAttribute("href", "/login");
    expect(
      screen.getByRole("link", { name: "Jelajahi Modul" }),
    ).toHaveAttribute("href", "#modul");
    expect(
      screen.getByText(
        "Gratis selamanya, bisa di-host sendiri, tanpa kartu kredit.",
      ),
    ).toBeInTheDocument();

    // Pratinjau UI produk.
    const preview = screen
      .getByText("Karyawan Hadir")
      .closest('div[aria-hidden="true"]') as HTMLElement;
    for (const text of [
      "app.openbizcrm.id",
      "PT Contoh Sejahtera",
      "Karyawan Hadir",
      "42 / 44",
      "95,4% tepat waktu",
      "Pipeline CRM",
      "Rp185 jt",
      "12 deal aktif",
      "Laba Bersih MTD",
      "Rp64,2 jt",
      "+14,8% bulan ini",
      "Proyek Berjalan",
      "8",
      "3 mendekati selesai",
      "Komposisi Pipeline CRM",
      "Rp185.000.000",
      "12 peluang aktif bulan berjalan",
      "Kualifikasi 20%",
      "Proposal 38%",
      "Negosiasi 26%",
      "Menang 16%",
      "Aktivitas Lintas Modul",
      "PT Nusantara Digital",
      "CRM · Proposal",
      "Rp75.000.000",
      "Aktif",
      "Payroll November 2026",
      "HRM · Penggajian",
      "Rp48.500.000",
      "Final",
      "INV-2026-0041 · PT Sinar Karya",
      "Faktur · AR",
      "Rp24.000.000",
      "Lunas",
    ]) {
      expect(within(preview).getByText(text)).toBeInTheDocument();
    }
    // Bar tersegmentasi: proporsi tahap pipeline.
    expect(
      Array.from(
        preview.querySelectorAll<HTMLElement>("span[style]"),
        (s) => s.style.width,
      ),
    ).toEqual(["20%", "38%", "26%", "16%"]);
    expect(
      within(preview).getByText("Aktivitas Lintas Modul").parentElement
        ?.textContent,
    ).toMatch(
      /PT Nusantara Digital.*Payroll November 2026.*INV-2026-0041 · PT Sinar Karya/s,
    );
  });

  it("lists the six modules with their description and tags", async () => {
    await renderLanding();

    const modul = section("modul");
    expect(
      within(modul).getByRole("heading", { level: 2, name: "Modul" }),
    ).toBeInTheDocument();
    expect(within(modul).getByText("Platform Terpadu")).toBeInTheDocument();
    expect(
      within(modul).getByText(
        "Enam modul terpadu yang berbagi satu data karyawan, pelanggan, dan transaksi.",
      ),
    ).toBeInTheDocument();

    const cards = Array.from(
      modul.querySelectorAll<HTMLElement>(".rounded-2xl"),
    );
    expect(
      cards.map((card) =>
        Array.from(
          card.querySelectorAll("h3, p, span.rounded-full"),
          (el) => el.textContent,
        ),
      ),
    ).toEqual(MODULES);
  });

  it("renders the pricing comparison table and the Mulai Gratis CTA", async () => {
    await renderLanding();

    const harga = section("harga");
    expect(
      within(harga).getByRole("heading", { level: 2, name: "Harga" }),
    ).toBeInTheDocument();
    expect(within(harga).getByText("Transparan & Terbuka")).toBeInTheDocument();
    expect(
      within(harga).getByText(
        "Satu-satunya biaya adalah server Anda sendiri. Bandingkan dengan langganan proprietari.",
      ),
    ).toBeInTheDocument();

    const table = within(harga).getByRole("table");
    expect(
      within(table).getByText(
        "Perbandingan berdasarkan informasi publik per Oktober 2026 dan dapat berubah sewaktu-waktu.",
      ),
    ).toBeInTheDocument();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent?.trim()),
    ).toEqual(["Perbandingan", "OpenBizCRM", "Kolabo"]);
    expect(
      Array.from(table.querySelectorAll("tbody tr"), (tr) =>
        Array.from(tr.querySelectorAll("th, td"), (cell) =>
          cell.textContent?.trim(),
        ),
      ),
    ).toEqual([
      ["Harga", "Rp0, gratis selamanya", "Flat Rp500rb/bulan"],
      ["Lisensi", "Sumber terbuka (MIT)", "Proprietari"],
      ["Host di server sendiri", "Ya", "Tidak"],
      [
        "Modul HRM, CRM, proyek, dan akuntansi",
        "Semua termasuk",
        "Sesuai paket langganan",
      ],
    ]);
    expect(
      within(harga).getByRole("link", { name: "Mulai Gratis" }),
    ).toHaveAttribute("href", "/login");
  });

  it("renders the five FAQ entries closed, each with its answer", async () => {
    await renderLanding();

    const faq = section("faq");
    expect(
      within(faq).getByRole("heading", { level: 2, name: "Tanya Jawab" }),
    ).toBeInTheDocument();
    expect(within(faq).getByText("Informasi")).toBeInTheDocument();
    expect(
      within(faq).getByText(
        "Hal yang paling sering ditanyakan tentang OpenBizCRM.",
      ),
    ).toBeInTheDocument();

    expect(
      Array.from(
        faq.querySelectorAll("details"),
        (d) =>
          [
            d.open,
            d.querySelector("summary")?.textContent,
            d.querySelector("summary + p")?.textContent,
          ] as const,
      ),
    ).toEqual([
      [
        false,
        "Apakah OpenBizCRM gratis?",
        "Ya. Kode sumbernya terbuka dengan lisensi MIT: Anda bebas memakai, mengubah, dan meng-host-nya sendiri tanpa biaya lisensi.",
      ],
      [
        false,
        "Apakah OpenBizCRM terafiliasi dengan Kolabo?",
        "Tidak. OpenBizCRM adalah proyek independen yang tidak terafiliasi dengan, didukung, atau disponsori oleh Kolabo maupun Langit Solutions.",
      ],
      [
        false,
        "Di mana data saya disimpan?",
        "Anda yang menentukan. Host di server atau VPS sendiri agar data tetap di tangan Anda, tanpa pengiriman data ke pihak ketiga di luar konfigurasi Anda.",
      ],
      [
        false,
        "Modul apa saja yang tersedia?",
        "HRM (karyawan, presensi, cuti, penggajian), CRM, proyek dan timesheet, akuntansi, chat tim, serta laporan lintas modul.",
      ],
      [
        false,
        "Bagaimana cara mulai mencoba?",
        "Masuk dengan akun Anda, lalu jelajahi dasbor: buat data karyawan, tambah peluang penjualan, atau catat jurnal pertama Anda.",
      ],
    ]);
  });

  it("renders the footer nav, the non-affiliation disclaimer and the MIT line", async () => {
    await renderLanding();

    const footer = screen.getByRole("contentinfo");
    expect(within(footer).getByText("OpenBizCRM")).toBeInTheDocument();
    const nav = within(footer).getByRole("navigation", {
      name: "Navigasi footer",
    });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => [a.textContent, a.getAttribute("href")]),
    ).toEqual([
      ["Modul", "#modul"],
      ["Harga", "#harga"],
      ["Tanya Jawab", "#faq"],
      ["Masuk", "/login"],
    ]);
    expect(
      within(footer).getByText(
        /OpenBizCRM adalah proyek sumber terbuka independen dan tidak terafiliasi dengan, didukung, atau disponsori oleh Kolabo maupun Langit Solutions\. Nama dan harga pembanding merujuk pada informasi publik dan dapat berubah\./,
      ),
    ).toBeInTheDocument();
    // Tahun dihitung saat modul dievaluasi — jangan diasumsikan angka tertentu.
    expect(
      within(footer).getByText(
        /© \d{4} OpenBizCRM — Sumber terbuka, lisensi MIT\./,
      ),
    ).toBeInTheDocument();
  });
});
