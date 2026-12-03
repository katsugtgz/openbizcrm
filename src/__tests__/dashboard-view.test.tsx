import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import {
  DashboardView,
  type DashboardActivityItem,
  type DashboardSummary,
  type PipelineSlice,
} from "@/app/(app)/dashboard/dashboard-view";

/**
 * Uji karakterisasi tampilan dashboard: mengunci apa yang dilihat pengguna
 * (judul seksi, label statistik, angka terformat, tautan, kondisi kosong) supaya
 * tampilan bisa dipecah ke komponen kecil tanpa mengubah hasil render.
 * Tampilan ini murni: props masuk, markup keluar, tidak ada server action yang
 * perlu di-stub.
 */

const ACTIVITIES: DashboardActivityItem[] = [
  {
    id: "ann-1",
    title: "Libur nasional",
    subtitle: "Kantor tutup tanggal 17 Agustus",
    href: "/pengumuman",
    kind: "announcement",
    badge: { label: "Pengumuman", variant: "neutral" },
  },
  {
    id: "deal-1",
    title: "Ekspansi PT Maju",
    subtitle: "Peluang penjualan CRM",
    meta: "Rp40.000.000",
    href: "/crm/deal-1",
    kind: "deal",
    badge: { label: "Terbuka", variant: "info" },
  },
  {
    id: "inv-1",
    title: "Faktur INV-001",
    subtitle: "Jatuh tempo 2026-12-05",
    meta: "Rp1.500.000",
    href: "/faktur/inv-1",
    kind: "invoice",
    badge: { label: "Lunas", variant: "success" },
  },
  {
    id: "proj-1",
    title: "Situs web",
    subtitle: "Proyek berjalan",
    href: "/proyek/proj-1",
    kind: "project",
  },
];

const SUMMARY: DashboardSummary = {
  presentToday: 12,
  totalEmployees: 20,
  pendingLeaves: 3,
  activeProjects: 4,
  totalProjects: 9,
  salesMtdFormatted: "Rp150.000.000",
  openDealsCount: 2,
  openDealsValueFormatted: "Rp80.000.000",
  netProfitFormatted: "Rp25.000.000",
  unpaidInvoicesCount: 2,
  pipelineSlices: [
    { label: "Terbuka", count: 2, value: 40000000, colorClass: "bg-chart-1" },
    { label: "Menang", count: 1, value: 30000000, colorClass: "bg-chart-2" },
    {
      label: "Kalah",
      count: 1,
      value: 10000000,
      colorClass: "bg-status-error-dot",
    },
  ],
  activities: ACTIVITIES,
};

const STAT_CARDS: [label: string, sublabel: string, href: string][] = [
  ["Karyawan Hadir", "dari 20 karyawan", "/presensi"],
  ["Cuti Menunggu", "Perlu persetujuan", "/cuti"],
  ["Proyek Aktif", "dari 9 proyek", "/proyek"],
  ["Penjualan Bulan Ini", "2 faktur belum lunas", "/akuntansi/laporan"],
];

const statCard = (label: string) => {
  const card = screen.getByText(label).closest("a");
  if (!card) throw new Error(`Kartu statistik "${label}" bukan tautan`);
  return card as HTMLElement;
};
const cardTitled = (title: string) => {
  const heading = screen.getByText(title, {
    selector: '[data-slot="card-title"]',
  });
  return heading.closest('[data-slot="card"]') as HTMLElement;
};
const hrefs = (scope: HTMLElement) =>
  within(scope)
    .getAllByRole("link")
    .map((link) => link.getAttribute("href"));
// Segmen batang pipeline, urutannya sama dengan urutan slice.
const segments = (scope: HTMLElement) =>
  Array.from(scope.querySelectorAll<HTMLElement>('[title$="% nilai)"]'));

describe("dashboard view without a summary", () => {
  it("shows the header and a placeholder in each of the four stat cards", () => {
    render(<DashboardView summary={null} />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Dashboard" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Utama")).toBeInTheDocument();
    expect(
      screen.getByText("Ringkasan aktivitas bisnis Anda hari ini."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Laporan Lintas Modul" }),
    ).toHaveAttribute("href", "/laporan");
    expect(
      screen.getByRole("link", { name: /Buka Pipeline CRM/ }),
    ).toHaveAttribute("href", "/crm");

    // Ikon dua kartu pertama ikut warna netral tanpa data; dua lainnya warnanya tetap.
    const placeholders: [label: string, sublabel: string, toneClass: string][] =
      [
        ["Karyawan Hadir", "Data presensi hari ini", "bg-muted"],
        ["Cuti Menunggu", "Status persetujuan", "bg-muted"],
        ["Proyek Aktif", "Proyek berjalan", "bg-status-purple-bg"],
        ["Penjualan Bulan Ini", "Pendapatan berjalan", "bg-brand-muted"],
      ];
    for (const [label, sublabel, toneClass] of placeholders) {
      const card = statCard(label);
      expect(within(card).getByText("—")).toBeInTheDocument();
      expect(within(card).getByText(sublabel)).toBeInTheDocument();
      expect(card.querySelector(`.${toneClass}`)).not.toBeNull();
    }
    expect(screen.getAllByText("—")).toHaveLength(4);
  });

  it("hides the sales health card so quick access spans the row, and shows the empty activity state", () => {
    render(<DashboardView summary={null} />);
    expect(
      screen.queryByText("Kesehatan Penjualan & Keuangan"),
    ).not.toBeInTheDocument();
    expect(cardTitled("Akses Cepat")).toHaveClass("lg:col-span-12");
    expect(screen.getByText("Belum ada aktivitas")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Aktivitas akan muncul di sini setelah modul mulai digunakan.",
      ),
    ).toBeInTheDocument();
  });
});

describe("dashboard view with a summary", () => {
  it("shows the attendance, leave, project and sales figures with their tone hints", () => {
    render(<DashboardView summary={SUMMARY} />);
    const expected: [label: string, value: string, toneClass: string][] = [
      ["Karyawan Hadir", "12", "bg-status-success-bg"],
      ["Cuti Menunggu", "3", "bg-status-warning-bg"],
      ["Proyek Aktif", "4", "bg-status-purple-bg"],
      ["Penjualan Bulan Ini", "Rp150.000.000", "bg-brand-muted"],
    ];
    for (const [label, value, toneClass] of expected) {
      const card = statCard(label);
      expect(within(card).getByText(value)).toBeInTheDocument();
      expect(card.querySelector(`.${toneClass}`)).not.toBeNull();
    }
    for (const [label, sublabel, href] of STAT_CARDS) {
      expect(statCard(label)).toHaveAttribute("href", href);
      expect(within(statCard(label)).getByText(sublabel)).toBeInTheDocument();
    }
  });

  it("reports calm figures as handled instead of needing attention", () => {
    render(
      <DashboardView
        summary={{
          ...SUMMARY,
          presentToday: 0,
          pendingLeaves: 0,
          unpaidInvoicesCount: 0,
        }}
      />,
    );
    expect(
      within(statCard("Karyawan Hadir")).getByText("dari 20 karyawan"),
    ).toBeInTheDocument();
    expect(
      statCard("Karyawan Hadir").querySelector(".bg-muted"),
    ).not.toBeNull();
    expect(
      within(statCard("Cuti Menunggu")).getByText("Semua tertangani"),
    ).toBeInTheDocument();
    expect(statCard("Cuti Menunggu").querySelector(".bg-muted")).not.toBeNull();
    expect(
      within(statCard("Penjualan Bulan Ini")).getByText(
        "Pendapatan bulan berjalan",
      ),
    ).toBeInTheDocument();
  });

  it("lists the finance figures and splits the pipeline bar by deal value", () => {
    render(<DashboardView summary={SUMMARY} />);
    const health = cardTitled("Kesehatan Penjualan & Keuangan");
    expect(health).toHaveClass("lg:col-span-7");
    expect(
      within(health).getByText(
        "Distribusi peluang CRM dan ringkasan posisi keuangan bulan berjalan.",
      ),
    ).toBeInTheDocument();
    expect(within(health).getByText("Detail")).toHaveAttribute(
      "href",
      "/akuntansi",
    );
    const tiles: [label: string, value: string][] = [
      ["Nilai Pipeline Aktif", "Rp80.000.000"],
      ["Laba Bersih Berjalan", "Rp25.000.000"],
      ["Faktur Belum Lunas", "2"],
    ];
    for (const [label, value] of tiles) {
      const labelEl = within(health).getByText(label);
      expect(labelEl.nextElementSibling).toHaveTextContent(value);
    }

    expect(
      within(health).getByText("Distribusi Nilai Deal (4 deal)"),
    ).toBeInTheDocument();
    expect(within(health).getByText("Total Rp80.000.000")).toBeInTheDocument();
    const bar = segments(health);
    // Sudut bulat hanya di ujung batang: kiri untuk slice pertama, kanan untuk terakhir.
    expect(
      bar.map((segment) => [
        segment.title,
        segment.style.width,
        segment.className,
      ]),
    ).toEqual([
      [
        "Terbuka: 2 deal (50% nilai)",
        "50%",
        "h-full bg-chart-1 rounded-l-full ",
      ],
      ["Menang: 1 deal (38% nilai)", "37.5%", "h-full bg-chart-2  "],
      [
        "Kalah: 1 deal (13% nilai)",
        "12.5%",
        "h-full bg-status-error-dot  rounded-r-full",
      ],
    ]);
    // Legenda memakai persentase yang dibulatkan.
    const legend = [
      "(2 deal · 50% nilai)",
      "(1 deal · 38% nilai)",
      "(1 deal · 13% nilai)",
    ];
    for (const entry of legend) {
      expect(within(health).getByText(entry)).toBeInTheDocument();
    }
    const lostLabel = within(health).getByText("Kalah", {
      selector: ".font-medium",
    });
    expect(lostLabel.previousElementSibling).toHaveClass(
      "rounded-full",
      "bg-status-error-dot",
    );
  });

  it("falls back to the deal count when the pipeline has no value", () => {
    const slices: PipelineSlice[] = [
      { label: "Terbuka", count: 3, value: 0, colorClass: "bg-chart-1" },
      { label: "Kalah", count: 1, value: 0, colorClass: "bg-status-error-dot" },
    ];
    render(<DashboardView summary={{ ...SUMMARY, pipelineSlices: slices }} />);
    const health = cardTitled("Kesehatan Penjualan & Keuangan");
    expect(within(health).getByText("Total Rp0")).toBeInTheDocument();
    expect(segments(health).map((s) => [s.title, s.style.width])).toEqual([
      ["Terbuka: 3 deal (75% nilai)", "75%"],
      ["Kalah: 1 deal (25% nilai)", "25%"],
    ]);
    expect(
      within(health).getByText("(3 deal · 75% nilai)"),
    ).toBeInTheDocument();
  });

  it("shows — for a pipeline total above the safe integer limit", () => {
    // Each slice is still safe (≤ MAX_SAFE_INTEGER); the sum of the two is not.
    const safeHalf = 5_000_000_000_000_000;
    const slices: PipelineSlice[] = [
      { label: "Terbuka", count: 2, value: safeHalf, colorClass: "bg-chart-1" },
      { label: "Menang", count: 1, value: safeHalf, colorClass: "bg-chart-2" },
    ];
    render(<DashboardView summary={{ ...SUMMARY, pipelineSlices: slices }} />);
    const health = cardTitled("Kesehatan Penjualan & Keuangan");
    expect(within(health).getByText("Total —")).toBeInTheDocument();
  });

  it("shows — instead of a valid-looking figure when a KPI could not be read", () => {
    // The aggregate query failed: the value is null, not 0.
    render(
      <DashboardView
        summary={{
          ...SUMMARY,
          presentToday: null,
          totalEmployees: null,
          pendingLeaves: null,
          activeProjects: null,
          totalProjects: null,
          openDealsCount: null,
          openDealsValueFormatted: "—",
          unpaidInvoicesCount: null,
          pipelineSlices: null,
        }}
      />,
    );

    const hadir = statCard("Karyawan Hadir");
    expect(within(hadir).getByText("—")).toBeInTheDocument();
    expect(within(hadir).getByText("dari — karyawan")).toBeInTheDocument();
    // A failed data read does not mean every leave request is handled.
    const cuti = statCard("Cuti Menunggu");
    expect(within(cuti).getByText("—")).toBeInTheDocument();
    expect(
      within(cuti).getByText("Data cuti tidak tersedia"),
    ).toBeInTheDocument();
    expect(within(cuti).queryByText("Semua tertangani")).toBeNull();
    const proyek = statCard("Proyek Aktif");
    expect(within(proyek).getByText("—")).toBeInTheDocument();
    expect(within(proyek).getByText("dari — proyek")).toBeInTheDocument();
    // An unavailable figure is not a warning: the icon stays neutral.
    for (const card of [hadir, cuti]) {
      expect(card.querySelector(".bg-muted")).not.toBeNull();
    }

    const health = cardTitled("Kesehatan Penjualan & Keuangan");
    const tiles: [label: string, value: string][] = [
      ["Nilai Pipeline Aktif", "—"],
      ["Laba Bersih Berjalan", "Rp25.000.000"],
      ["Faktur Belum Lunas", "—"],
    ];
    for (const [label, value] of tiles) {
      expect(
        within(health).getByText(label).nextElementSibling,
      ).toHaveTextContent(value);
    }
    expect(
      within(health).getByText("Distribusi pipeline tidak tersedia."),
    ).toBeInTheDocument();
    expect(segments(health)).toHaveLength(0);
    expect(within(health).queryByText(/Total Rp/)).toBeNull();
  });

  it("keeps a thin pipeline slice visible and drops a slice without any share", () => {
    render(
      <DashboardView
        summary={{
          ...SUMMARY,
          pipelineSlices: [
            {
              label: "Terbuka",
              count: 1,
              value: 99000000,
              colorClass: "bg-chart-1",
            },
            {
              label: "Menang",
              count: 0,
              value: 0,
              colorClass: "bg-chart-2",
            },
            {
              label: "Kalah",
              count: 1,
              value: 1000000,
              colorClass: "bg-status-error-dot",
            },
          ],
        }}
      />,
    );
    const health = cardTitled("Kesehatan Penjualan & Keuangan");
    expect(segments(health).map((s) => [s.title, s.style.width])).toEqual([
      ["Terbuka: 1 deal (99% nilai)", "99%"],
      ["Kalah: 1 deal (1% nilai)", "4%"],
    ]);
    expect(within(health).getByText("(0 deal · 0% nilai)")).toBeInTheDocument();
  });

  it("omits the pipeline distribution when there are no deals", () => {
    render(<DashboardView summary={{ ...SUMMARY, pipelineSlices: [] }} />);
    expect(screen.queryByText(/Distribusi Nilai Deal/)).not.toBeInTheDocument();
    expect(screen.getByText("Nilai Pipeline Aktif")).toBeInTheDocument();
  });

  it("lists recent activity with its amount and status, each linking to the record", () => {
    render(<DashboardView summary={SUMMARY} />);
    const activity = cardTitled("Aktivitas Terbaru");
    expect(activity).toHaveClass("lg:col-span-7");
    expect(
      within(activity).getByText(
        "Pembaruan terkini dari CRM, faktur, dan pengumuman.",
      ),
    ).toBeInTheDocument();
    expect(hrefs(activity)).toEqual([
      "/laporan",
      "/pengumuman",
      "/crm/deal-1",
      "/faktur/inv-1",
      "/proyek/proj-1",
    ]);

    const deal = within(activity).getByRole("link", {
      name: /Ekspansi PT Maju/,
    });
    expect(deal).toHaveTextContent("Peluang penjualan CRM");
    // Nilai tampil dua kali: ringkas di layar sempit, lengkap di layar lebar.
    expect(within(deal).getAllByText(/Rp40\.000\.000/)).toHaveLength(2);
    expect(deal.querySelector('[data-slot="badge"]')).toHaveAttribute(
      "data-variant",
      "info",
    );
    expect(deal.querySelector('[data-slot="badge"]')).toHaveTextContent(
      "Terbuka",
    );

    const invoice = within(activity).getByRole("link", {
      name: /Faktur INV-001/,
    });
    expect(invoice.querySelector('[data-slot="badge"]')).toHaveAttribute(
      "data-variant",
      "success",
    );

    // Aktivitas tanpa nilai dan tanpa status hanya menampilkan judul dan keterangan.
    const project = within(activity).getByRole("link", { name: /Situs web/ });
    expect(project).toHaveTextContent("Proyek berjalan");
    expect(project.textContent).not.toMatch(/Rp\d/);
    expect(project.querySelector('[data-slot="badge"]')).toBeNull();
  });

  it("shows the empty activity state when there is nothing to list", () => {
    render(<DashboardView summary={{ ...SUMMARY, activities: [] }} />);
    expect(screen.getByText("Belum ada aktivitas")).toBeInTheDocument();
    expect(
      screen.getByText("Kesehatan Penjualan & Keuangan"),
    ).toBeInTheDocument();
  });

  it("links every quick access entry and task shortcut to its module", () => {
    render(<DashboardView summary={SUMMARY} />);
    const quick = cardTitled("Akses Cepat");
    expect(quick).toHaveClass("lg:col-span-5");
    expect(
      within(quick).getByText("Lompat langsung ke modul utama harian Anda."),
    ).toBeInTheDocument();
    expect(hrefs(quick)).toEqual([
      "/karyawan",
      "/presensi",
      "/crm",
      "/proyek",
      "/akuntansi",
      "/pos",
    ]);
    const quickText: [href: string, label: string, desc: string][] = [
      ["/karyawan", "Karyawan", "Data SDM & gaji"],
      ["/presensi", "Presensi", "Absensi hari ini"],
      ["/crm", "CRM Pipeline", "Papan peluang"],
      ["/proyek", "Proyek", "Kanban & timesheet"],
      ["/akuntansi", "Akuntansi", "Jurnal & laporan"],
      ["/pos", "Kasir POS", "Transaksi cepat"],
    ];
    for (const [href, label, desc] of quickText) {
      const link = within(quick)
        .getAllByRole("link")
        .find((el) => el.getAttribute("href") === href);
      expect(link).toHaveTextContent(label);
      expect(link).toHaveTextContent(desc);
    }
    // Hover mengubah warna latar dan garis tepi, bukan ukuran.
    expect(within(quick).getAllByRole("link")[0]).toHaveClass(
      "duration-150",
      "hover:border-border-strong",
      "hover:bg-accent/65",
    );

    const tasks = cardTitled("Pintasan Tugas");
    expect(tasks).toHaveClass("lg:col-span-5");
    expect(hrefs(tasks)).toEqual([
      "/karyawan/baru",
      "/faktur",
      "/akuntansi/anggaran",
      "/obrolan",
    ]);
    const taskText: [href: string, label: string, sub: string][] = [
      ["/karyawan/baru", "Tambah karyawan baru", "Onboarding SDM & gaji pokok"],
      [
        "/faktur",
        "Buat & kirim faktur penjualan",
        "Posting otomatis jurnal AR",
      ],
      [
        "/akuntansi/anggaran",
        "Pantau realisasi anggaran",
        "Bandingkan beban aktual vs budget",
      ],
      ["/obrolan", "Buka percakapan tim", "Chat langsung & grup cabang"],
    ];
    for (const [href, label, sub] of taskText) {
      const link = within(tasks)
        .getAllByRole("link")
        .find((el) => el.getAttribute("href") === href);
      expect(link).toHaveTextContent(label);
      expect(link).toHaveTextContent(sub);
    }
  });
});
