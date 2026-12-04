import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const { pushMock, searchPaletteMock } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  searchPaletteMock: vi.fn(async () => [] as unknown[]),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

// Isolasi dari graf server (db/auth): pencarian record dikontrol per-test.
vi.mock("@/app/actions/palette-search", () => ({
  searchPaletteAction: searchPaletteMock,
}));

import {
  CommandPalette,
  CommandPaletteTrigger,
} from "./command-palette";

function ControlledShell() {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <CommandPaletteTrigger onOpen={() => setOpen((prev) => !prev)} />
      <CommandPalette open={open} onOpenChange={setOpen} />
    </>
  );
}

function openPalette() {
  render(<ControlledShell />);
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  return screen.getByRole("combobox", { name: "Cari halaman atau record" });
}

describe("CommandPalette", () => {
  beforeEach(() => {
    pushMock.mockClear();
    searchPaletteMock.mockReset();
    searchPaletteMock.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens on Ctrl+K with the full nav index, closes on Escape", () => {
    const input = openPalette();
    expect(input).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Obrolan/ })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      screen.queryByRole("combobox", { name: "Cari halaman atau record" }),
    ).not.toBeInTheDocument();
  });

  it("opens and closes on Cmd+K (metaKey) and ignores Ctrl+K inside external inputs", () => {
    render(
      <>
        <input aria-label="Kolom luar" />
        <ControlledShell />
      </>,
    );
    const externalInput = screen.getByRole("textbox", { name: "Kolom luar" });
    fireEvent.keyDown(externalInput, { key: "k", ctrlKey: true });
    expect(
      screen.queryByRole("combobox", { name: "Cari halaman atau record" }),
    ).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(
      screen.getByRole("combobox", { name: "Cari halaman atau record" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(
      screen.queryByRole("combobox", { name: "Cari halaman atau record" }),
    ).not.toBeInTheDocument();
  });

  it("filters nav locally and navigates on Enter", () => {
    const input = openPalette();
    fireEvent.change(input, { target: { value: "obrol" } });
    expect(screen.getByRole("option", { name: /Obrolan/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /Penggajian/ }),
    ).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(pushMock).toHaveBeenCalledWith("/obrolan");
    expect(
      screen.queryByRole("combobox", { name: "Cari halaman atau record" }),
    ).not.toBeInTheDocument();
  });

  it("moves the active option with arrow keys (wrap-around)", () => {
    const input = openPalette();
    fireEvent.change(input, { target: { value: "obrol" } });
    const only = screen.getByRole("option", { name: /Obrolan/ });
    // Satu hasil: panah tetap di opsi yang sama (wrap 1 item).
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(only).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(only).toHaveAttribute("aria-selected", "true");
  });

  it("shows the empty state for a query with no hits", () => {
    const input = openPalette();
    fireEvent.change(input, { target: { value: "zzz-tidak-ada" } });
    expect(screen.getByText("Tidak ada hasil.")).toBeInTheDocument();
  });

  it("toggles via lifted state when CommandPaletteTrigger is clicked", () => {
    render(<ControlledShell />);
    fireEvent.click(
      screen.getByRole("button", { name: /Buka pencarian cepat/ }),
    );
    expect(
      screen.getByRole("combobox", { name: "Cari halaman atau record" }),
    ).toBeInTheDocument();
  });

  it("renders debounced server records without re-filtering and hides stale records when query changes", async () => {
    vi.useFakeTimers();
    searchPaletteMock.mockResolvedValue([
      {
        id: "Karyawan:emp-1",
        group: "Karyawan",
        title: "Hasil Server Tanpa Token Query",
        subtitle: "EMP-001",
        href: "/karyawan/emp-1",
      },
    ]);

    const input = openPalette();
    fireEvent.change(input, { target: { value: "obrol" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(220);
    });

    expect(searchPaletteMock).toHaveBeenCalledWith("obrol");
    expect(screen.getByRole("option", { name: /Obrolan/ })).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /Hasil Server Tanpa Token Query/ }),
    ).toBeInTheDocument();

    // Query changes before next debounce completes: stale records clear immediately.
    searchPaletteMock.mockResolvedValue([]);
    fireEvent.change(input, { target: { value: "obrolan" } });
    expect(
      screen.queryByRole("option", { name: /Hasil Server Tanpa Token Query/ }),
    ).not.toBeInTheDocument();
  });
});
