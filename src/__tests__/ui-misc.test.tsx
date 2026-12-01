import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { GanttChart } from "@/app/(app)/proyek/[projectId]/gantt";
import { CommandPalette } from "@/components/palette/command-palette";
import { TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableHeaderRow } from "@/components/table-header-row";

/**
 * Characterization checks for small UI findings: the Gantt week labels, the
 * command palette backdrop, and the shared table header row. The palette's
 * record search is a server action, so it is replaced by a spy.
 */
const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));
// Isolasi dari graf server: pencarian record selalu kosong.
vi.mock("@/app/actions/palette-search", () => ({
  searchPaletteAction: vi.fn(async () => []),
}));

const COMBOBOX = "Cari halaman atau record";

// Label minggu Gantt: tengah malam UTC diformat id-ID (hari + bulan singkat).
const weekLabel = (isoDate: string) =>
  new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${isoDate}T00:00:00Z`));

// Elemen yang membawa warna backdrop overlay (di luar panel dialog).
const backdrop = () =>
  document.querySelector(".bg-black\\/40") as HTMLElement | null;

// Indeks kolom minggu (1-based) tempat sebuah bar gantt berada.
function weekIndexOf(bar: Element): number {
  const cell = bar.parentElement as HTMLElement;
  const weekCells = Array.from(cell.parentElement!.children).filter((c) =>
    c.classList.contains("border-l"),
  );
  return weekCells.indexOf(cell) + 1;
}

function openPalette() {
  render(<CommandPalette />);
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  return screen.getByRole("combobox", { name: COMBOBOX });
}

beforeEach(() => {
  vi.clearAllMocks();
  pushMock.mockReset();
});

describe("GanttChart week header", () => {
  it("shows the empty hint when no task has a due date", () => {
    render(
      <GanttChart
        tasks={[
          {
            id: "t1",
            title: "Tanpa due",
            status: "todo",
            dueDate: null,
            createdAt: "2025-05-07T09:00:00Z",
          },
        ]}
      />,
    );
    expect(
      screen.getByText("Tambahkan due date pada task untuk melihat gantt."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
  });

  it("labels one Monday-started week column each, in Indonesian", () => {
    // Rabu 7 Mei s/d Selasa 20 Mei: minggu Senin 5, 12, 19 Mei.
    render(
      <GanttChart
        tasks={[
          {
            id: "t1",
            title: "Rancang",
            status: "in_progress",
            dueDate: "2025-05-20",
            createdAt: "2025-05-07T09:00:00Z",
          },
        ]}
      />,
    );
    const group = screen.getByRole("group", {
      name: "Gantt 1 task dalam 3 minggu",
    });
    expect(
      within(group)
        .getAllByText(/^\d{1,2} \w{3}$/)
        .map((el) => el.textContent),
    ).toEqual([
      weekLabel("2025-05-05"),
      weekLabel("2025-05-12"),
      weekLabel("2025-05-19"),
    ]);
  });

  it("places each bar in the week its task was created", () => {
    render(
      <GanttChart
        tasks={[
          {
            id: "t1",
            title: "Rancang",
            status: "in_progress",
            dueDate: "2025-05-20",
            createdAt: "2025-05-07T09:00:00Z",
          },
          {
            id: "t2",
            title: "Desain",
            status: "review",
            dueDate: "2025-05-14",
            createdAt: "2025-05-13T02:00:00Z",
          },
        ]}
      />,
    );
    const rancang = document.querySelector(
      '[title="Rancang: 2025-05-07 → 2025-05-20"]',
    );
    const desain = document.querySelector(
      '[title="Desain: 2025-05-13 → 2025-05-14"]',
    );
    expect(rancang).not.toBeNull();
    expect(desain).not.toBeNull();
    // Minggu pertama (5 Mei) dan minggu kedua (12 Mei).
    expect(weekIndexOf(rancang!)).toBe(1);
    expect(weekIndexOf(desain!)).toBe(2);
  });

  it("keeps a task that starts or falls due exactly on a Monday inside that week", () => {
    // Batas minggu: task di atas dibuat di tengah minggu, jadi pergeseran
    // satu minggu pada task yang tepat di Senin tidak ketahuan.
    render(
      <GanttChart
        tasks={[
          {
            id: "t1",
            title: "Mulai Senin",
            status: "todo",
            dueDate: "2025-05-13",
            createdAt: "2025-05-12T00:00:00Z",
          },
          {
            id: "t2",
            title: "Tempo Senin",
            status: "todo",
            dueDate: "2025-05-12",
            createdAt: "2025-05-07T09:00:00Z",
          },
        ]}
      />,
    );
    const startsMonday = document.querySelector(
      '[title="Mulai Senin: 2025-05-12 → 2025-05-13"]',
    );
    const dueMonday = document.querySelector(
      '[title="Tempo Senin: 2025-05-07 → 2025-05-12"]',
    );
    expect(startsMonday).not.toBeNull();
    expect(dueMonday).not.toBeNull();

    // Dibuat Senin 12 Mei: mulai dari minggu kedua, bukan digeser ke pertama.
    expect(weekIndexOf(startsMonday!)).toBe(2);
    expect((startsMonday as HTMLElement).style.width).toBe("calc(100% - 8px)");
    // Tempo Senin 12 Mei: bar menyentuh minggu 5 Mei dan 12 Mei (dua kolom).
    expect(weekIndexOf(dueMonday!)).toBe(1);
    expect((dueMonday as HTMLElement).style.width).toBe("calc(200% - 7px)");
  });
});

describe("CommandPalette backdrop", () => {
  it("closes on a mousedown on the backdrop only", () => {
    const input = openPalette();
    fireEvent.mouseDown(
      screen.getByRole("listbox", { name: "Hasil pencarian" }),
    );
    fireEvent.mouseDown(
      screen.getByRole("dialog", { name: "Pencarian cepat" }),
    );
    expect(input).toBeInTheDocument();
    fireEvent.mouseDown(backdrop()!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("backdrop is a real button outside the dialog and out of the tab order", () => {
    openPalette();
    const backdropButton = screen.getByRole("button", {
      name: "Tutup pencarian",
    });
    expect(backdropButton).toHaveAttribute("tabindex", "-1");
    expect(backdrop()).toBe(backdropButton);
    expect(
      screen.getByRole("dialog", { name: "Pencarian cepat" }),
    ).not.toContainElement(backdropButton);
    // preventDefault: fokus tidak pindah ke backdrop saat ditekan.
    expect(fireEvent.mouseDown(backdropButton)).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes on a bare click on the backdrop", () => {
    openPalette();
    // Hanya click, tanpa mousedown sebelumnya: cara aktifasi yang wajib
    // dijawab sebuah tombol (element.click(), teknologi bantuan).
    fireEvent.click(screen.getByRole("button", { name: "Tutup pencarian" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps Tab on the search field and returns focus to the trigger on Escape", async () => {
    render(
      <>
        <button
          type="button"
          onClick={() =>
            document.dispatchEvent(new CustomEvent("palette:toggle"))
          }
        >
          buka
        </button>
        <CommandPalette />
      </>,
    );
    const trigger = screen.getByRole("button", { name: "buka" });
    trigger.focus();
    fireEvent.click(trigger);
    const input = screen.getByRole("combobox", { name: COMBOBOX });
    await waitFor(() => expect(input).toHaveFocus());
    // preventDefault: fokus tidak pindah saat Tab.
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(false);
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});

describe("TableHeaderRow", () => {
  const LABELS = ["Nama", "Perusahaan", "Jabatan", "Email", "Telepon"];

  it("renders one column header per label and ends with a right-aligned Aksi column", () => {
    render(
      <table>
        <TableHeaderRow labels={LABELS} />
      </table>,
    );
    expect(
      screen.getAllByRole("columnheader").map((h) => h.textContent),
    ).toEqual([...LABELS, "Aksi"]);
    expect(screen.getByRole("columnheader", { name: "Aksi" })).toHaveClass(
      "text-right",
    );
  });

  it("renders the same markup as the literal header it replaced", () => {
    const { container: shared, unmount } = render(
      <table>
        <TableHeaderRow labels={LABELS} />
      </table>,
    );
    const sharedMarkup = shared.innerHTML;
    unmount();
    const { container: literal } = render(
      <table>
        <TableHeader>
          <TableRow>
            <TableHead>Nama</TableHead>
            <TableHead>Perusahaan</TableHead>
            <TableHead>Jabatan</TableHead>
            <TableHead>Email</TableHead>
            <TableHead>Telepon</TableHead>
            <TableHead className="text-right">Aksi</TableHead>
          </TableRow>
        </TableHeader>
      </table>,
    );
    expect(sharedMarkup).toBe(literal.innerHTML);
  });
});
