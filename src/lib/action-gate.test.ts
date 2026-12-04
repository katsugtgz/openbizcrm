import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountingError } from "@/lib/accounting/engine";
import { ApprovalError, ApprovalNotFoundError } from "@/lib/approval";
import { InvalidDateError } from "@/lib/date";
import { DocNumberError } from "@/lib/doc-number";
import { MoneyError } from "@/lib/money";
import { NotFoundError, OrgScopeError } from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";

const wire = vi.hoisted(() => ({
  requireWorkspaceSession: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: wire.revalidatePath,
}));
vi.mock("@/lib/workspace-session", () => ({
  requireWorkspaceSession: wire.requireWorkspaceSession,
}));

import { mapActionError, runAction } from "./action-gate";

const SESSION = {
  user: { id: "user_1", email: "budi@contoh.co.id", sessionId: "s1" },
  userId: "11111111-1111-4111-8111-111111111111",
  orgId: "22222222-2222-4222-8222-222222222222",
  role: "member" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  wire.requireWorkspaceSession.mockResolvedValue(SESSION);
});

describe("runAction", () => {
  it("propagates workspace redirects thrown by requireWorkspaceSession before try/catch", async () => {
    wire.requireWorkspaceSession.mockRejectedValueOnce(
      new Error("NEXT_REDIRECT;/login"),
    );
    const handler = vi.fn();

    await expect(
      runAction({ scope: "test" }, handler),
    ).rejects.toThrow("NEXT_REDIRECT;/login");
    expect(handler).not.toHaveBeenCalled();
    expect(wire.revalidatePath).not.toHaveBeenCalled();
  });

  it("checks minRole in memory and returns Akses ditolak without invoking handler", async () => {
    const handler = vi.fn();

    const res = await runAction(
      { scope: "test", minRole: "admin", revalidate: "/x" },
      handler,
    );

    expect(res).toStrictEqual({ ok: false, error: "Akses ditolak." });
    expect(handler).not.toHaveBeenCalled();
    expect(wire.revalidatePath).not.toHaveBeenCalled();
  });

  it("omits extra keys on void return and merges returned payload on object return", async () => {
    const voidRes = await runAction(
      { scope: "test", revalidate: ["/a", "/b"] },
      async () => {},
    );
    expect(voidRes).toStrictEqual({ ok: true });
    expect(wire.revalidatePath).toHaveBeenCalledTimes(2);
    expect(wire.revalidatePath).toHaveBeenNthCalledWith(1, "/a");
    expect(wire.revalidatePath).toHaveBeenNthCalledWith(2, "/b");

    wire.revalidatePath.mockReset();
    const dataRes = await runAction(
      { scope: "test", revalidate: (d) => `/item/${d.id}` },
      async () => ({ id: "42", message: "Tersimpan." }),
    );
    expect(dataRes).toStrictEqual({
      ok: true,
      id: "42",
      message: "Tersimpan.",
    });
    expect(wire.revalidatePath).toHaveBeenCalledExactlyOnceWith("/item/42");
  });

  it("skips revalidatePath and applies errorDefaults on error", async () => {
    const res = await runAction(
      {
        scope: "proyek",
        revalidate: "/proyek",
        errorDefaults: { created: 0 },
      },
      async () => {
        throw new ValidationError("Belum ada template tugas.");
      },
    );

    expect(res).toStrictEqual({
      ok: false,
      created: 0,
      error: "Belum ada template tugas.",
    });
    expect(wire.revalidatePath).not.toHaveBeenCalled();
  });

  it("supports custom onError handling without leaking properties to other errors", async () => {
    class VoiceReuploadError extends Error {
      constructor(message: string) {
        super(message);
        this.name = "VoiceReuploadError";
      }
    }

    const res1 = await runAction(
      {
        scope: "obrolan",
        onError: (err) =>
          err instanceof VoiceReuploadError
            ? { ok: false, error: err.message, reupload: true }
            : undefined,
      },
      async () => {
        throw new VoiceReuploadError("Unggah ulang.");
      },
    );
    expect(res1).toStrictEqual({
      ok: false,
      error: "Unggah ulang.",
      reupload: true,
    });

    const res2 = await runAction(
      {
        scope: "obrolan",
        onError: (err) =>
          err instanceof VoiceReuploadError
            ? { ok: false, error: err.message, reupload: true }
            : undefined,
      },
      async () => {
        throw new NotFoundError("Percakapan tidak ditemukan.");
      },
    );
    expect(res2).toStrictEqual({
      ok: false,
      error: "Percakapan tidak ditemukan.",
    });
  });
});

describe("mapActionError", () => {
  it("maps OrgScopeError to Akses ditolak.", () => {
    expect(
      mapActionError(
        new OrgScopeError("INSUFFICIENT_ROLE", "Butuh admin"),
        "test",
      ),
    ).toStrictEqual({ ok: false, error: "Akses ditolak." });
  });

  it("reflects allowlisted domain error classes and service domain error names", () => {
    class CustomValidation extends ValidationError {}
    class InvoiceError extends Error {
      constructor(message: string) {
        super(message);
        this.name = "InvoiceError";
      }
    }
    class ReviewError extends Error {
      constructor(message: string) {
        super(message);
        this.name = "ReviewError";
      }
    }

    const cases: Error[] = [
      new ValidationError("Input wajib diisi."),
      new CustomValidation("Sisa cuti tidak cukup."),
      new NotFoundError("Data tidak ditemukan."),
      new AccountingError("Entri tidak seimbang."),
      new InvalidDateError("Tanggal bukan tanggal kalender valid."),
      new MoneyError("Input harus angka."),
      new DocNumberError("Prefix nomor dokumen tidak valid."),
      new ApprovalError("Approval chain kosong."),
      new ApprovalNotFoundError(),
      new InvoiceError("Invoice minimal 1 item."),
      new ReviewError("Periode penilaian sudah ditutup."),
    ];

    for (const err of cases) {
      expect(mapActionError(err, "test")).toStrictEqual({
        ok: false,
        error: err.message,
      });
    }
  });

  it("masks Postgres, Drizzle, TypeError, and plain Error values and logs via console.error", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const pgErr = Object.assign(
        new Error('Failed query: insert into "invoices" ...'),
        { code: "23505", detail: "Key (number)=(INV-001) already exists." },
      );

      expect(mapActionError(pgErr, "faktur")).toStrictEqual({
        ok: false,
        error: "Terjadi kesalahan. Coba lagi.",
      });
      expect(
        mapActionError(new TypeError("Cannot read properties of null"), "crm"),
      ).toStrictEqual({
        ok: false,
        error: "Terjadi kesalahan. Coba lagi.",
      });
      expect(
        mapActionError(new Error("raw internal error"), "akuntansi"),
      ).toStrictEqual({
        ok: false,
        error: "Terjadi kesalahan. Coba lagi.",
      });
      expect(mapActionError("string error", "pos")).toStrictEqual({
        ok: false,
        error: "Terjadi kesalahan. Coba lagi.",
      });
      expect(spy).toHaveBeenCalledTimes(4);
    } finally {
      spy.mockRestore();
    }
  });
});
