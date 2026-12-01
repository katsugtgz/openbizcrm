import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTheme } from "next-themes";
/**
 * Dua perilaku kecil yang bergerak atau berubah warna: sub-navigasi
 * Akuntansi yang menggulir dirinya sendiri, dan warna bar browser yang
 * mengikuti tema pilihan pengguna.
 */
const nav = vi.hoisted(() => ({ pathname: "/akuntansi/anggaran" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
}));

import { AkuntansiNav } from "@/app/(app)/akuntansi/akuntansi-nav";
import { ThemeProvider } from "@/components/theme-provider";

const accountingBar = () =>
  screen.getByRole("navigation", { name: "Submenu Akuntansi" });

/** jsdom has no layout: give the nav bar and its tabs fixed sizes. */
function sizeBar(bar: HTMLElement, widths: Partial<Record<string, number>>) {
  for (const [prop, value] of Object.entries(widths)) {
    Object.defineProperty(bar, prop, {
      value,
      configurable: true,
      writable: true,
    });
  }
}

afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  document.head
    .querySelectorAll('meta[name="theme-color"]')
    .forEach((m) => m.remove());
  document.documentElement.classList.remove("dark");
  localStorage.removeItem("theme");
  delete (window as { matchMedia?: unknown }).matchMedia;
});

describe("accounting sub-navigation", () => {
  it("bringing the current tab into view scrolls the nav bar only, never the window", () => {
    // scrollIntoView juga menggulir jendela kalau nav sudah lewat layar.
    const windowScroll = vi.fn();
    Element.prototype.scrollIntoView = windowScroll;
    const view = render(<AkuntansiNav />);
    const bar = accountingBar();
    // Tab "Laporan" mulai 520px dari kiri di bar selebar 400px.
    sizeBar(bar, { clientWidth: 400 });
    const laporan = screen.getByRole("link", { name: "Laporan" });
    Object.defineProperty(laporan, "offsetLeft", {
      value: 520,
      configurable: true,
    });
    Object.defineProperty(laporan, "offsetWidth", {
      value: 120,
      configurable: true,
    });
    nav.pathname = "/akuntansi/laporan";

    view.rerender(<AkuntansiNav />);

    expect(windowScroll).not.toHaveBeenCalled();
    expect(bar.scrollLeft).toBe(380);
  });

  it("fades an edge only once a whole fade band is hidden", () => {
    render(<AkuntansiNav />);
    const bar = accountingBar();
    // 3px tersembunyi: belum ada yang layak dipudarkan.
    sizeBar(bar, { clientWidth: 400, scrollWidth: 403, scrollLeft: 0 });
    fireEvent.scroll(bar);
    expect(bar.className).not.toContain("mask-image");

    sizeBar(bar, { scrollWidth: 440 });
    fireEvent.scroll(bar);
    expect(bar.className).toContain("mask-image");
  });
});

describe("browser bar color", () => {
  it("follows the theme the user picks, not only the theme of the OS", async () => {
    // OS terang; Next merender satu meta per media query dan browser
    // memakai yang cocok dengan OS.
    const osMeta = document.createElement("meta");
    osMeta.name = "theme-color";
    osMeta.media = "(prefers-color-scheme: light)";
    osMeta.content = "#f5f5f7";
    document.head.append(osMeta);
    // jsdom has no matchMedia, which next-themes listens to.
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) => ({
        matches: query.includes("light"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      }),
      configurable: true,
    });
    const Probe = () => {
      const { setTheme } = useTheme();
      return (
        <button type="button" onClick={() => setTheme("dark")}>
          Pakai gelap
        </button>
      );
    };
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Pakai gelap" }));

    await waitFor(() => expect(osMeta.content).toBe("#111113"));
  });
});
