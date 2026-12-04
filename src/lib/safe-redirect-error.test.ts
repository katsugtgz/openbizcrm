import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NotFoundError, OrgScopeError, UUIDContractError } from "./org-scope";
import { AccountingError } from "./accounting/engine";
import { ApprovalError } from "./approval/engine";
import { MoneyError } from "./money";
import { PenaltyValidationError } from "./penalty/validate";
import { InvalidWhatsappTransitionError } from "./whatsapp/session-state";
import {
  ValidationError,
  safeActionError,
  safeRedirectError,
} from "./safe-redirect-error";

describe("safeRedirectError", () => {
  it("reflects typed ValidationError messages", () => {
    expect(
      safeRedirectError(
        new ValidationError("Nomor karyawan wajib diisi."),
        "Gagal menyimpan karyawan.",
      ),
    ).toBe("Nomor karyawan wajib diisi.");
  });

  it("reflects ValidationError subclass messages", () => {
    class CustomError extends ValidationError {}
    expect(
      safeRedirectError(new CustomError("Alasan khusus."), "fallback"),
    ).toBe("Alasan khusus.");
  });

  it("maps OrgScopeError to access-denied", () => {
    expect(
      safeRedirectError(
        new OrgScopeError("INSUFFICIENT_ROLE", "butuh admin"),
        "fallback",
      ),
    ).toBe("Akses ditolak.");
  });

  it("maps plain and driver errors to the fallback", () => {
    expect(safeRedirectError(new Error("nope"), "fallback")).toBe("fallback");
    const driver = Object.assign(new Error("duplicate key value"), {
      code: "23505",
      detail: "Key (email)=(a@b.c) already exists.",
    });
    expect(safeRedirectError(driver, "fallback")).toBe("fallback");
  });

  it("only static literals are passed to new ValidationError", () => {
    // Structural enforcement (cubic pr10 r4): the whitelist's guarantee
    // is that reflected text is developer-authored. Any template-literal
    // construction could interpolate user-controlled data into ?error=.
    const root = process.cwd(); // vitest runs from the repo root
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          walk(p);
          continue;
        }
        if (!/\.tsx?$/.test(name)) continue;
        const src = readFileSync(p, "utf8");
        const re = /new ValidationError\(\s*`/g;
        if (re.test(src)) offenders.push(p);
      }
    };
    walk(join(root, "src"));
    expect(offenders).toEqual([]);
  });

  it("InsufficientBalanceError interpolates server-computed values only", () => {
    // The single dynamic whitelisted message: day counts and a fixed
    // label — never user-supplied strings.
    const root = process.cwd(); // vitest runs from the repo root
    const src = readFileSync(join(root, "src/lib/leave/repo.ts"), "utf8");
    const m = /new InsufficientBalanceError\(\s*`([^`]*)`/.exec(src);
    expect(m).not.toBeNull();
    const holes = [...m![1].matchAll(/\$\{([^}]*)\}/g)].map((h) => h[1]);
    expect(holes.length).toBeGreaterThan(0);
    for (const h of holes) {
      expect(["label", "days", "existing[field]"]).toContain(h);
    }
  });
});

describe("safeActionError", () => {
  it("allows typed domain errors without leaking internal PG/SDK errors", () => {
    expect(
      safeActionError(new ValidationError("Input tidak valid."), "fallback"),
    ).toBe("Input tidak valid.");
    expect(
      safeActionError(new NotFoundError("Faktur tidak ditemukan."), "fallback"),
    ).toBe("Faktur tidak ditemukan.");
    expect(
      safeActionError(
        new AccountingError("Jurnal tidak seimbang."),
        "fallback",
      ),
    ).toBe("Jurnal tidak seimbang.");
    expect(
      safeActionError(
        new MoneyError("Jumlah tidak boleh negatif."),
        "fallback",
      ),
    ).toBe("Jumlah tidak boleh negatif.");
    expect(
      safeActionError(
        new PenaltyValidationError("Poin harus 1-100."),
        "fallback",
      ),
    ).toBe("Poin harus 1-100.");
    expect(
      safeActionError(new ApprovalError("Self-approval dilarang."), "fallback"),
    ).toBe("Self-approval dilarang.");
    expect(
      safeActionError(
        new InvalidWhatsappTransitionError("disconnected", "connected"),
        "fallback",
      ),
    ).toContain("Transisi");

    for (const name of [
      "InvoiceError",
      "PosError",
      "PayrollError",
      "ChatError",
      "ConfigError",
      "DriveError",
      "PenaltyError",
      "AssetError",
      "BudgetError",
      "AttendanceError",
      "ApprovalNotFoundError",
      "LastOwnerError",
    ]) {
      const err = new Error(`Pesan domain ${name}`);
      err.name = name;
      expect(safeActionError(err, "fallback")).toBe(`Pesan domain ${name}`);
    }
  });

  it("maps OrgScopeError to Akses ditolak.", () => {
    expect(
      safeActionError(
        new OrgScopeError("INSUFFICIENT_ROLE", "butuh admin"),
        "fallback",
      ),
    ).toBe("Akses ditolak.");
  });

  it("masks plain, UUIDContractError, and PG/SDK driver errors while logging", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(safeActionError(new Error("raw internal error"), "fallback")).toBe(
        "fallback",
      );
      expect(
        safeActionError(
          new UUIDContractError("orgId", "WorkOS IDs cannot query"),
          "fallback",
        ),
      ).toBe("fallback");
      const pgErr = Object.assign(new Error("duplicate key value violates"), {
        name: "PostgresError",
        code: "23505",
        detail: "Key (email)=(secret@x.id) already exists.",
        severity: "ERROR",
      });
      expect(safeActionError(pgErr, "fallback")).toBe("fallback");
      expect(spy).toHaveBeenCalledTimes(3);
    } finally {
      spy.mockRestore();
    }
  });
});
