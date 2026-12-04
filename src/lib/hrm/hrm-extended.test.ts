import { describe, it, expect } from "vitest";
import {
  validateShiftName,
  validateShiftTime,
  validateShiftWindow,
  validateIsoDate,
} from "./shifts-service";
import {
  buildRemoteReason,
  isRemoteWorkMode,
  validateRemoteRequestInput,
} from "./wfh-service";
import { normalizeVisitInput, validateCoordinates } from "./visits-service";
import {
  canDisburseClaim,
  deriveClaimDisplayStatus,
  validateClaimAmount,
  validateReimbursementInput,
} from "./reimbursement-service";
import {
  resolveMealClaimInput,
  validateMenuInput,
  validateMenuPrice,
} from "./canteen-service";
import {
  assertOnboardReady,
  canAdvanceCandidate,
  parseInterviewAt,
  RECRUITMENT_STAGE_TRANSITIONS,
  validateCandidateInput,
} from "./recruitment-service";
import {
  assertWithdrawBalance,
  computeMonthlyInstallment,
  computeNextLoanInstallment,
  computeRemainingLoanPrincipal,
  computeSavingsBalance,
  nextLoanStateAfterInstallment,
} from "./savings-loans-service";
import { validateOptionalIsoDate } from "@/lib/repos/hrm-repo";
import { ValidationError } from "@/lib/safe-redirect-error";
import { MoneyError } from "@/lib/money";

describe("shifts pure validation", () => {
  it("validates HH:MM times and allows overnight shifts", () => {
    expect(validateShiftTime(" 09:00 ")).toBe("09:00");
    expect(validateShiftTime("23:59")).toBe("23:59");
    expect(() => validateShiftTime("24:00")).toThrow(ValidationError);
    expect(() => validateShiftTime("9:00")).toThrow(ValidationError);
    expect(() => validateShiftTime("12:60")).toThrow(ValidationError);

    expect(validateShiftWindow("09:00", "17:00")).toEqual({
      startTime: "09:00",
      endTime: "17:00",
    });
    // Overnight shift is valid
    expect(validateShiftWindow("22:00", "06:00")).toEqual({
      startTime: "22:00",
      endTime: "06:00",
    });
    expect(() => validateShiftWindow("09:00", "09:00")).toThrow(
      ValidationError,
    );
  });

  it("validates shift name and ISO dates", () => {
    expect(validateShiftName(" Shift Pagi ")).toBe("Shift Pagi");
    expect(() => validateShiftName("   ")).toThrow(ValidationError);
    expect(() => validateShiftName("x".repeat(101))).toThrow(ValidationError);

    expect(validateIsoDate("2026-10-18")).toBe("2026-10-18");
    expect(() => validateIsoDate("2026-02-30")).toThrow(ValidationError);
    expect(() => validateIsoDate("18-10-2026")).toThrow(ValidationError);
    // L17: reject year 0000 and out-of-range years
    expect(() => validateIsoDate("0000-01-01")).toThrow(ValidationError);
    expect(() => validateIsoDate("1899-12-31")).toThrow(ValidationError);
    expect(() => validateIsoDate("2101-01-01")).toThrow(ValidationError);
  });

  it("M47: validates employee hireDate strictly (blocks PG infinity / invalid calendar)", () => {
    expect(validateOptionalIsoDate(null, "Tanggal masuk")).toBeNull();
    expect(validateOptionalIsoDate("", "Tanggal masuk")).toBeNull();
    expect(validateOptionalIsoDate("2026-06-15", "Tanggal masuk")).toBe(
      "2026-06-15",
    );
    expect(() => validateOptionalIsoDate("infinity", "Tanggal masuk")).toThrow(
      ValidationError,
    );
    expect(() => validateOptionalIsoDate("-infinity", "Tanggal masuk")).toThrow(
      ValidationError,
    );
    expect(() =>
      validateOptionalIsoDate("0000-01-01", "Tanggal masuk"),
    ).toThrow(ValidationError);
    expect(() =>
      validateOptionalIsoDate("2026-02-30", "Tanggal masuk"),
    ).toThrow(ValidationError);
  });
});

describe("wfh/wfa pure rules", () => {
  it("identifies remote modes and builds formatted reasons", () => {
    expect(isRemoteWorkMode("wfh")).toBe(true);
    expect(isRemoteWorkMode("wfa")).toBe(true);
    expect(isRemoteWorkMode("cuti")).toBe(false);

    expect(buildRemoteReason("wfh", null, null)).toBeNull();
    expect(buildRemoteReason("wfh", "", "Fokus laporan")).toBe(
      "[WFH] Fokus laporan",
    );
    expect(buildRemoteReason("wfa", "Bandung", "Kunjungan mitra")).toBe(
      "[WFA · Bandung] Kunjungan mitra",
    );
  });

  it("validates WFH/WFA request dates and WFA location requirement", () => {
    const ok = validateRemoteRequestInput({
      mode: "wfa",
      startDate: "2026-11-01",
      endDate: "2026-11-03",
      locationNote: "Yogyakarta",
      reason: "Koordinasi cabang",
    });
    expect(ok.days).toBe(3);
    expect(ok.combinedReason).toBe("[WFA · Yogyakarta] Koordinasi cabang");

    expect(() =>
      validateRemoteRequestInput({
        mode: "wfa",
        startDate: "2026-11-01",
        endDate: "2026-11-01",
        locationNote: "   ",
      }),
    ).toThrow(ValidationError);

    expect(() =>
      validateRemoteRequestInput({
        mode: "wfh",
        startDate: "2026-11-05",
        endDate: "2026-11-01",
      }),
    ).toThrow(ValidationError);
  });
});

describe("visits pure validation", () => {
  it("enforces both-or-neither coordinate bounds", () => {
    expect(validateCoordinates(null, null)).toEqual({
      latitude: null,
      longitude: null,
    });
    expect(validateCoordinates("", "  ")).toEqual({
      latitude: null,
      longitude: null,
    });
    expect(validateCoordinates(-6.2, 106.816666)).toEqual({
      latitude: "-6.200000",
      longitude: "106.816666",
    });
    expect(() => validateCoordinates(-6.2, null)).toThrow(ValidationError);
    expect(() => validateCoordinates(null, 106.8)).toThrow(ValidationError);
    expect(() => validateCoordinates(91, 106.8)).toThrow(ValidationError);
    expect(() => validateCoordinates(-6.2, 181)).toThrow(ValidationError);
    expect(() => validateCoordinates("abc", "106.8")).toThrow(ValidationError);
  });

  it("normalizes visit inputs", () => {
    const res = normalizeVisitInput({
      clientName: "  PT Maju Jaya  ",
      locationLabel: "  Jl. Sudirman Kav 52  ",
      latitude: -6.225,
      longitude: 106.809,
      notes: "  Presentasi Q4  ",
    });
    expect(res).toEqual({
      clientName: "PT Maju Jaya",
      locationLabel: "Jl. Sudirman Kav 52",
      latitude: "-6.225000",
      longitude: "106.809000",
      notes: "Presentasi Q4",
    });
    expect(() =>
      normalizeVisitInput({ clientName: "", locationLabel: "Jakarta" }),
    ).toThrow(ValidationError);
  });
});

describe("reimbursement pure validation", () => {
  it("enforces positive integer IDR claim amounts", () => {
    expect(validateClaimAmount(150_000)).toBe(150_000);
    expect(() => validateClaimAmount(0)).toThrow(ValidationError);
    expect(() => validateClaimAmount(-1000)).toThrow(MoneyError);
    expect(() => validateClaimAmount(12.5)).toThrow(MoneyError);
  });

  it("computes disburse readiness and display status", () => {
    expect(canDisburseClaim("pending", null)).toBe(false);
    expect(canDisburseClaim("rejected", null)).toBe(false);
    expect(canDisburseClaim("approved", null)).toBe(true);
    expect(canDisburseClaim("approved", new Date())).toBe(false);

    expect(deriveClaimDisplayStatus("approved", null)).toBe("approved");
    expect(deriveClaimDisplayStatus("approved", new Date())).toBe("paid");
  });

  it("validates reimbursement/kasbon payload", () => {
    const valid = validateReimbursementInput({
      kind: "kasbon",
      title: "  Uang muka perjalanan dinas  ",
      amount: 750_000,
      expenseDate: "2026-10-15",
      notes: " Surabaya ",
    });
    expect(valid).toEqual({
      kind: "kasbon",
      title: "Uang muka perjalanan dinas",
      amount: 750_000,
      expenseDate: "2026-10-15",
      notes: "Surabaya",
    });
    expect(() =>
      validateReimbursementInput({
        kind: "invalid",
        title: "Tes",
        amount: 1000,
        expenseDate: "2026-10-15",
      }),
    ).toThrow(ValidationError);
  });
});

describe("canteen pure validation", () => {
  it("validates menu price (0 allowed) and resolves meal claims", () => {
    expect(validateMenuPrice(0)).toBe(0);
    expect(validateMenuPrice(25_000)).toBe(25_000);
    expect(() => validateMenuPrice(-1)).toThrow(MoneyError);

    expect(validateMenuInput({ name: " Nasi Gudeg ", price: 22_000 })).toEqual({
      name: "Nasi Gudeg",
      price: 22_000,
      isAvailable: true,
    });

    expect(
      resolveMealClaimInput({
        name: "Soto Ayam",
        price: 18_000,
        isAvailable: true,
      }),
    ).toEqual({ itemName: "Soto Ayam", amount: 18_000 });

    expect(() =>
      resolveMealClaimInput({
        name: "Soto Ayam",
        price: 18_000,
        isAvailable: false,
      }),
    ).toThrow(ValidationError);

    expect(resolveMealClaimInput(null, " Makan Siang ", 30_000)).toEqual({
      itemName: "Makan Siang",
      amount: 30_000,
    });
  });
});

describe("recruitment pure pipeline transitions", () => {
  it("enforces stage transition DAG and terminal states", () => {
    expect(RECRUITMENT_STAGE_TRANSITIONS.hired).toEqual([]);
    expect(RECRUITMENT_STAGE_TRANSITIONS.rejected).toEqual([]);
    expect(canAdvanceCandidate("applied", "screening")).toBe(true);
    expect(canAdvanceCandidate("applied", "offer")).toBe(false);
    expect(canAdvanceCandidate("screening", "interview")).toBe(true);
    expect(canAdvanceCandidate("interview", "offer")).toBe(true);
    expect(canAdvanceCandidate("offer", "hired")).toBe(true);
    expect(canAdvanceCandidate("offer", "rejected")).toBe(true);
    expect(canAdvanceCandidate("hired", "rejected")).toBe(false);
  });

  it("checks onboard readiness and candidate input", () => {
    expect(() => assertOnboardReady("offer")).not.toThrow();
    expect(() => assertOnboardReady("interview")).toThrow(ValidationError);
    expect(() => assertOnboardReady("hired")).toThrow(ValidationError);

    expect(
      validateCandidateInput({
        name: " Dewi Lestari ",
        email: " Dewi@Example.COM ",
        phone: " 08123456789 ",
      }),
    ).toEqual({
      name: "Dewi Lestari",
      email: "dewi@example.com",
      phone: "08123456789",
      notes: null,
    });
    expect(() =>
      validateCandidateInput({ name: "Dewi", email: "not-an-email" }),
    ).toThrow(ValidationError);
  });

  it("M35: parses naive datetime-local interviewAt as WIB (+07:00), preserves explicit offsets", () => {
    const naive = parseInterviewAt("2026-12-10T10:00");
    expect(naive.toISOString()).toBe("2026-12-10T03:00:00.000Z");
    const withSec = parseInterviewAt("2026-12-10T14:30:00");
    expect(withSec.toISOString()).toBe("2026-12-10T07:30:00.000Z");
    const explicit = parseInterviewAt("2026-12-10T10:00:00Z");
    expect(explicit.toISOString()).toBe("2026-12-10T10:00:00.000Z");
    expect(() => parseInterviewAt("not-a-date")).toThrow(ValidationError);
  });
});

describe("savings & loans pure calculations", () => {
  it("computes integer ceiling monthly installment and guards bounds (M32)", () => {
    expect(computeMonthlyInstallment(10_000_000, 10)).toBe(1_000_000);
    expect(computeMonthlyInstallment(1_000_000, 3)).toBe(333_334);
    expect(() => computeMonthlyInstallment(0, 12)).toThrow(ValidationError);
    expect(() => computeMonthlyInstallment(5, 12)).toThrow(ValidationError);
    expect(() => computeMonthlyInstallment(1_000_000, 0)).toThrow(
      ValidationError,
    );
    expect(() => computeMonthlyInstallment(1_000_000, 121)).toThrow(
      ValidationError,
    );
    expect(() => computeMonthlyInstallment(1_000_000.5, 10)).toThrow(
      MoneyError,
    );

    // M32: Final installment clamps to exact remaining principal (no overcharge)
    const monthly = computeMonthlyInstallment(1_000_000, 3); // 333_334
    const p1 = computeNextLoanInstallment(1_000_000, monthly, 0, 3);
    const p2 = computeNextLoanInstallment(1_000_000, monthly, 1, 3);
    const p3 = computeNextLoanInstallment(1_000_000, monthly, 2, 3);
    expect([p1, p2, p3]).toEqual([333_334, 333_334, 333_332]);
    expect(p1 + p2 + p3).toBe(1_000_000);
    expect(computeRemainingLoanPrincipal(1_000_000, monthly, 2)).toBe(333_332);
    expect(computeRemainingLoanPrincipal(1_000_000, monthly, 3)).toBe(0);
  });

  it("enforces withdraw balance and computes ledger sum", () => {
    expect(
      computeSavingsBalance([
        { kind: "deposit", amount: 500_000 },
        { kind: "deposit", amount: 250_000 },
        { kind: "withdrawal", amount: 150_000 },
      ]),
    ).toBe(600_000);

    expect(() => assertWithdrawBalance(600_000, 600_000)).not.toThrow();
    expect(() => assertWithdrawBalance(600_000, 600_001)).toThrow(
      ValidationError,
    );
    expect(() => assertWithdrawBalance(600_000, 0)).toThrow(ValidationError);
  });

  it("transitions loan state after installment and stops when paid", () => {
    expect(nextLoanStateAfterInstallment(0, 3)).toEqual({
      installmentsPaid: 1,
      status: "active",
    });
    expect(nextLoanStateAfterInstallment(2, 3)).toEqual({
      installmentsPaid: 3,
      status: "paid",
    });
    expect(() => nextLoanStateAfterInstallment(3, 3)).toThrow(ValidationError);
  });
});
