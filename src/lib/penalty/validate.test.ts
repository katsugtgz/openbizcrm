import { describe, it, expect } from "vitest";
import { ValidationError } from "@/lib/safe-redirect-error";
import {
  PENALTY_POINTS_MAX,
  PENALTY_POINTS_MIN,
  PENALTY_REASON_MAX_LENGTH,
  PenaltyValidationError,
  assertPenaltyNote,
  assertPenaltyPoints,
  assertPenaltyReason,
  assertPenaltySeverity,
} from "./validate";

describe("assertPenaltySeverity", () => {
  it("accepts the three severities", () => {
    expect(assertPenaltySeverity("ringan")).toBe("ringan");
    expect(assertPenaltySeverity("sedang")).toBe("sedang");
    expect(assertPenaltySeverity("berat")).toBe("berat");
  });

  it("rejects unknown values", () => {
    expect(() => assertPenaltySeverity("kritis")).toThrow(
      PenaltyValidationError,
    );
    expect(() => assertPenaltySeverity("")).toThrow(PenaltyValidationError);
  });
});

describe("assertPenaltyPoints", () => {
  it("accepts the 1..100 boundary values", () => {
    expect(() => assertPenaltyPoints(PENALTY_POINTS_MIN)).not.toThrow();
    expect(() => assertPenaltyPoints(PENALTY_POINTS_MAX)).not.toThrow();
    expect(() => assertPenaltyPoints(25)).not.toThrow();
  });

  it("rejects out-of-range and non-integers", () => {
    for (const bad of [0, -5, 101, 1.5, NaN]) {
      expect(() => assertPenaltyPoints(bad)).toThrow(PenaltyValidationError);
    }
  });
});

describe("assertPenaltyReason", () => {
  it("trims and returns the reason", () => {
    expect(assertPenaltyReason("  Terlambat apel  ")).toBe("Terlambat apel");
  });

  it("rejects empty and over-long reasons", () => {
    expect(() => assertPenaltyReason("   ")).toThrow(PenaltyValidationError);
    expect(() =>
      assertPenaltyReason("x".repeat(PENALTY_REASON_MAX_LENGTH + 1)),
    ).toThrow(PenaltyValidationError);
  });
});

describe("assertPenaltyNote", () => {
  it("maps blank to null and keeps text", () => {
    expect(assertPenaltyNote("")).toBeNull();
    expect(assertPenaltyNote("  ")).toBeNull();
    expect(assertPenaltyNote(" SP-1 ")).toBe("SP-1");
  });
});

describe("PenaltyValidationError", () => {
  it("extends ValidationError for safe user-facing feedback", () => {
    expect(new PenaltyValidationError("Alasan wajib.")).toBeInstanceOf(
      ValidationError,
    );
  });
});
