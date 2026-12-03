import type { ReactNode } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatCard } from "@/components/stat-card";

/**
 * Ukuran nominal di kartu KPI. Rumus ukurannya ada di CSS (container query)
 * dan hanya bisa diukur di browser. Yang dicek di sini perkiraan lebar nominal
 * yang diberikan ke CSS lewat variabel --n, dalam em.
 */
function estimatedEm(value: ReactNode) {
  const { container } = render(<StatCard label="Penjualan" value={value} />);
  return container.querySelector("p")!.style.getPropertyValue("--n");
}

describe("StatCard number size", () => {
  it("caps only a nominal that cannot fit and leaves short ones alone", () => {
    // Lebar asli "Rp285.000.000" terukur 7,31em (Figtree 600, tabular-nums).
    // Perkiraan tidak boleh kurang dari itu, dan tidak jauh lebih besar:
    // nominal panjang tetap sebesar mungkin.
    const money = Number(estimatedEm("Rp285.000.000"));
    expect(money).toBeGreaterThan(7.31);
    expect(money).toBeLessThan(7.31 * 1.2);

    expect(Number(estimatedEm("0"))).toBeCloseTo(0.64);
    expect(Number(estimatedEm(12))).toBeCloseTo(1.28);
  });

  // Lebar tiap karakter di browser, dalam em (Figtree 600, tabular-nums).
  const MEASURED: [string, number][] = [
    ["0", 0.625],
    ["R", 0.633],
    ["p", 0.593],
    [".", 0.228],
    [",", 0.241],
    [" ", 0.237],
    ["-", 0.407],
    ["—", 1.096],
  ];

  it.each(MEASURED)(
    "counts %j at its measured width or a little above",
    (char, measured) => {
      // Tidak boleh lebih sempit dari ukuran asli (teks luber keluar kartu),
      // dan tidak jauh lebih lebar (nominal menyusut lebih dari perlu).
      const estimate = Number(estimatedEm(char));
      expect(estimate).toBeGreaterThanOrEqual(measured);
      expect(estimate).toBeLessThanOrEqual(measured * 1.1 + 0.012);
    },
  );

  it("a value that is not text keeps the old cap", () => {
    expect(estimatedEm(<strong>12</strong>)).toBe("");
  });
});
