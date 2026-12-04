import {
  Briefcase,
  Calculator,
  ListChecks,
  MessageCircle,
  TrendingUp,
  Users,
} from "lucide-react";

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

/** Grid enam modul: ikon berwarna, deskripsi, dan tag fitur. */
export function LandingModules() {
  return (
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
  );
}
