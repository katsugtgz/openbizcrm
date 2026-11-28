import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

// Isolasi dari graf server (db/auth): pencarian record selalu kosong.
vi.mock("@/app/actions/palette-search", () => ({
  searchPaletteAction: vi.fn(async () => []),
}));

import { CommandPalette } from "./command-palette";

function openPalette() {
  render(<CommandPalette />);
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  return screen.getByRole("combobox", { name: "Cari halaman atau record" });
}

describe("CommandPalette", () => {
  beforeEach(() => {
    pushMock.mockClear();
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

  it("toggles via the palette:toggle custom event (header trigger)", () => {
    render(<CommandPalette />);
    act(() => {
      document.dispatchEvent(new CustomEvent("palette:toggle"));
    });
    expect(
      screen.getByRole("combobox", { name: "Cari halaman atau record" }),
    ).toBeInTheDocument();
  });
});
