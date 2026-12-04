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
  /** Meta theme-color seperti yang dirender server: satu per tema OS. */
  function themeMeta(scheme: "light" | "dark") {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.media = `(prefers-color-scheme: ${scheme})`;
    meta.content = scheme === "dark" ? "#111113" : "#f5f5f7";
    document.head.append(meta);
    return meta;
  }
  // jsdom has no matchMedia, which next-themes listens to.
  function osIs(os: () => string) {
    Object.defineProperty(window, "matchMedia", {
      value: (query: string) => ({
        matches: query.includes(os()),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      }),
      configurable: true,
    });
  }
  const Probe = () => {
    const { setTheme } = useTheme();
    return (
      <button type="button" onClick={() => setTheme("dark")}>
        Pakai gelap
      </button>
    );
  };

  it("follows the theme the user picks, not only the theme of the OS", async () => {
    // OS terang; browser memakai meta yang media query-nya cocok dengan OS.
    const light = themeMeta("light");
    osIs(() => "light");
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Pakai gelap" }));

    await waitFor(() => expect(light.content).toBe("#111113"));
  });

  it("keeps the picked theme after the OS switches between light and dark", async () => {
    // Tema gelap dipilih selagi OS gelap: hanya meta gelap yang cocok dengan OS.
    let os = "dark";
    const light = themeMeta("light");
    themeMeta("dark");
    osIs(() => os);
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Pakai gelap" }));
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );

    // OS berganti ke terang: browser kini memakai meta terang.
    os = "light";

    expect(light.content).toBe("#111113");
  });

  it("follows the picked theme again after a navigation replaces the tags", async () => {
    // Navigasi klien merender ulang <head>: node meta lama hilang dan node
    // baru membawa warna dari server, tanpa perubahan tema.
    osIs(() => "light");
    const server = themeMeta("light");
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Pakai gelap" }));
    await waitFor(() => expect(server.content).toBe("#111113"));

    server.remove();
    const fresh = themeMeta("light");

    await waitFor(() => expect(fresh.content).toBe("#111113"));
  });
});
