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

  it("counts the minus sign and the dash at their measured width or wider", () => {
    // Tanda minus terukur 0,41em dan "—" 1,096em; keduanya tidak boleh
    // dihitung lebih sempit dari itu.
    expect(Number(estimatedEm("-Rp12.345"))).toBeGreaterThan(
      0.407 + 0.633 + 0.593 + 5 * 0.625 + 0.228,
    );
    expect(Number(estimatedEm("—"))).toBeGreaterThanOrEqual(1.096);
  });

  it("a value that is not text keeps the old cap", () => {
    expect(estimatedEm(<strong>12</strong>)).toBe("");
  });
});
