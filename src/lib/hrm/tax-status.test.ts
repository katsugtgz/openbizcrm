import { describe, it, expect } from "vitest";
import { formatTaxStatus } from "./tax-status";

describe("formatTaxStatus", () => {
  it("formats standard DJP PTKP codes with slashes", () => {
    expect(formatTaxStatus("TK0")).toBe("TK/0");
    expect(formatTaxStatus("TK3")).toBe("TK/3");
    expect(formatTaxStatus("K1")).toBe("K/1");
    expect(formatTaxStatus("KI1")).toBe("K/I/1");
    expect(formatTaxStatus("  ki2 ")).toBe("K/I/2");
  });

  it("returns unknown values unchanged", () => {
    expect(formatTaxStatus("CUSTOM")).toBe("CUSTOM");
    expect(formatTaxStatus("")).toBe("");
  });
});
