import { describe, expect, it } from "vitest";
import {
  InvalidDateError,
  MONTH_NUMBERS,
  MONTHS,
  assertISODate,
  formatWIB,
  formatWIBParts,
  jakartaDateISO,
  jakartaMonthISO,
  monthName,
  periodFromRaw,
  shiftMonth,
} from "./date";

describe("jakartaDateISO & jakartaMonthISO", () => {
  it("converts UTC timestamps near midnight to Jakarta calendar dates", () => {
    expect(jakartaDateISO(new Date("2026-11-28T16:59:59Z"))).toBe("2026-11-28");
    expect(jakartaDateISO(new Date("2026-11-28T17:00:00Z"))).toBe("2026-11-29");
    expect(jakartaMonthISO(new Date("2026-11-30T17:00:00Z"))).toBe("2026-12");
  });

  it("defaults to current Date when called without arguments", () => {
    expect(jakartaDateISO()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(jakartaMonthISO()).toMatch(/^\d{4}-\d{2}$/);
  });
});

describe("assertISODate", () => {
  it("accepts valid calendar dates including leap day", () => {
    expect(assertISODate("2026-02-28", "Tanggal")).toBe("2026-02-28");
    expect(assertISODate("2024-02-29", "Tanggal")).toBe("2024-02-29");
  });

  it("rejects non-YYYY-MM-DD and impossible calendar dates with InvalidDateError", () => {
    expect(() => assertISODate("2026-2-3", "Tanggal")).toThrow(InvalidDateError);
    expect(() => assertISODate("2026-2-3", "Tanggal")).toThrow(/YYYY-MM-DD/);
    expect(() => assertISODate("2026-02-30", "Tanggal")).toThrow(
      InvalidDateError,
    );
    expect(() => assertISODate("2026-02-30", "Tanggal")).toThrow(/kalender/);
    expect(() => assertISODate("2026-13-01", "Tanggal")).toThrow(/kalender/);
  });

  it("supports custom domain error factory", () => {
    class CustomDateError extends Error {}
    expect(() =>
      assertISODate(
        "2026-02-30",
        "Jatuh tempo",
        (m) => new CustomDateError(m),
      ),
    ).toThrow(CustomDateError);
  });
});

describe("MONTHS, MONTH_NUMBERS, monthName, periodFromRaw", () => {
  it("provides Indonesian month names and two-digit month numbers", () => {
    expect(MONTHS).toHaveLength(12);
    expect(MONTHS[0]).toBe("Januari");
    expect(MONTHS[11]).toBe("Desember");
    expect(MONTH_NUMBERS).toEqual([
      "01",
      "02",
      "03",
      "04",
      "05",
      "06",
      "07",
      "08",
      "09",
      "10",
      "11",
      "12",
    ]);
    expect(monthName(1)).toBe("Januari");
    expect(monthName(12)).toBe("Desember");
    expect(monthName(0)).toBe("");
    expect(monthName(13)).toBe("");
  });

  it("validates YYYY-MM periods in periodFromRaw", () => {
    expect(periodFromRaw("2026-01")).toBe("2026-01");
    expect(periodFromRaw("2026-12")).toBe("2026-12");
    expect(periodFromRaw(undefined)).toBeUndefined();
    expect(periodFromRaw("2026-00")).toBeUndefined();
    expect(periodFromRaw("2026-13")).toBeUndefined();
    expect(periodFromRaw("2026-1")).toBeUndefined();
    expect(periodFromRaw("invalid")).toBeUndefined();
  });
});

describe("formatWIB & formatWIBParts", () => {
  it("formats WIB timestamp matching existing UI contract", () => {
    expect(formatWIB(new Date("2026-11-15T05:00:00Z"))).toBe(
      "2026-11-15 12:00 WIB",
    );
    expect(formatWIB(new Date("2026-11-16T10:30:00Z"))).toBe(
      "2026-11-16 17:30 WIB",
    );
  });

  it("formats full, dateLabel, and timeLabel in WIB", () => {
    const parts = formatWIBParts(new Date("2026-11-28T17:05:00Z"));
    expect(parts.full).toBe("2026-11-29 00:05 WIB");
    expect(parts.timeLabel).toBe("00:05");
    expect(parts.dateLabel).toMatch(/2026/);
    expect(parts.dateLabel).toMatch(/29/);
  });
});

describe("shiftMonth", () => {
  it("shifts across months and year boundaries", () => {
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-10", 1)).toBe("2026-11");
  });
});
