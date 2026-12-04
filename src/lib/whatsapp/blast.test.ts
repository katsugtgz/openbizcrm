import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./service", () => ({
  // The per-message path (one transaction per row). sendBlast must not use
  // it any more; this mock exists so that can be asserted.
  enqueueWhatsappMessage: vi.fn(),
  enqueueWhatsappBatch: vi.fn(
    async (
      _u: string,
      _o: string,
      items: ReadonlyArray<{ phone: string; message: string }>,
    ) =>
      items.map((item) => ({
        id: `row-${item.phone}`,
        orgId: _o,
        phone: item.phone,
        message: item.message,
        status: "queued" as const,
        attempts: 0,
        lastError: null,
        sentAt: null,
        claimedAt: null,
        createdAt: new Date(),
      })),
  ),
  maskPhone: vi.fn((p: string) => `masked(${p})`),
}));

vi.mock("@/lib/org-scope", () => ({
  requireOrgRole: vi.fn(async () => ({ role: "admin" as const })),
}));

import { enqueueWhatsappBatch, enqueueWhatsappMessage } from "./service";
import {
  BLAST_AUDIT_PHONE_SAMPLE,
  BLAST_DEFAULT_RATE_PER_MINUTE,
  BLAST_MAX_RECIPIENTS,
  blastIntervalMs,
  chunkArray,
  maskedPhoneSample,
  planBlast,
  sendBlast,
} from "./blast";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("blastIntervalMs / planBlast (pure)", () => {
  it("20/menit -> interval 3000ms; estimasi (n-1)*interval", () => {
    expect(blastIntervalMs(20)).toBe(3000);
    expect(blastIntervalMs(BLAST_DEFAULT_RATE_PER_MINUTE)).toBe(3000);
    expect(planBlast(4, 20)).toEqual({
      intervalMs: 3000,
      estimatedTotalMs: 9000,
    });
    expect(planBlast(1, 20).estimatedTotalMs).toBe(0);
    expect(planBlast(0, 20).estimatedTotalMs).toBe(0);
  });

  it("menolak laju <= 0 / bukan angka dan jumlah negatif", () => {
    expect(() => blastIntervalMs(0)).toThrow("> 0");
    expect(() => blastIntervalMs(-5)).toThrow("> 0");
    expect(() => blastIntervalMs(Number.NaN)).toThrow("> 0");
    expect(() => planBlast(-1, 20)).toThrow(">= 0");
    expect(() => planBlast(1.5, 20)).toThrow(">= 0");
  });
});

describe("chunkArray (pure)", () => {
  it("memotong dengan sisa terakhir lebih kecil", () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkArray([], 3)).toEqual([]);
    expect(() => chunkArray([1], 0)).toThrow("> 0");
  });
});

describe("maskedPhoneSample (pure)", () => {
  it("menyamarkan + membatasi sampel", () => {
    expect(maskedPhoneSample(["a", "b", "c"], 2)).toEqual([
      "masked(a)",
      "masked(b)",
    ]);
    const many = Array.from({ length: 50 }, (_, i) => `p${i}`);
    expect(maskedPhoneSample(many)).toHaveLength(BLAST_AUDIT_PHONE_SAMPLE);
  });
});

describe("sendBlast (mocked service)", () => {
  it("antre semua penerima dalam SATU panggilan batch, urut, dengan audit blast", async () => {
    const res = await sendBlast("u", "o", {
      recipients: [{ phone: "+6281" }, { phone: "+6282" }],
      message: " Promo! ",
    });
    expect(res).toEqual({
      enqueuedIds: ["row-+6281", "row-+6282"],
      count: 2,
      ratePerMinute: BLAST_DEFAULT_RATE_PER_MINUTE,
      intervalMs: 3000,
    });
    // One transaction for all recipients; list order = queue order. The
    // blast audit is included in the same transaction.
    expect(vi.mocked(enqueueWhatsappBatch).mock.calls).toEqual([
      [
        "u",
        "o",
        [
          { phone: "+6281", message: "Promo!" },
          { phone: "+6282", message: "Promo!" },
        ],
        {
          action: "whatsapp.blast.send",
          metadata: {
            count: 2,
            ratePerMinute: BLAST_DEFAULT_RATE_PER_MINUTE,
            intervalMs: 3000,
            phones: ["masked(+6281)", "masked(+6282)"],
          },
        },
      ],
    ]);
    // The per-message path (one transaction per recipient) is no longer used.
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });

  it("kegagalan batch: error diteruskan, tidak ada antrean per-pesan", async () => {
    vi.mocked(enqueueWhatsappBatch).mockRejectedValueOnce(
      new Error(
        "Sesi WhatsApp belum tersambung — hubungkan dulu sebelum mengirim.",
      ),
    );
    await expect(
      sendBlast("u", "o", {
        recipients: [{ phone: "+6281" }, { phone: "+6282" }],
        message: "Promo!",
      }),
    ).rejects.toThrow("belum tersambung");
    expect(enqueueWhatsappBatch).toHaveBeenCalledTimes(1);
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });

  it("menolak: pesan kosong, penerima kosong, over-cap, laju invalid", async () => {
    await expect(
      sendBlast("u", "o", { recipients: [{ phone: "x" }], message: "  " }),
    ).rejects.toThrow("wajib diisi");
    await expect(
      sendBlast("u", "o", { recipients: [], message: "hi" }),
    ).rejects.toThrow("kosong");
    await expect(
      sendBlast("u", "o", {
        recipients: Array.from({ length: BLAST_MAX_RECIPIENTS + 1 }, () => ({
          phone: "x",
        })),
        message: "hi",
      }),
    ).rejects.toThrow("Maksimal");
    await expect(
      sendBlast("u", "o", {
        recipients: [{ phone: "x" }],
        message: "hi",
        ratePerMinute: 0,
      }),
    ).rejects.toThrow("> 0");
    expect(enqueueWhatsappBatch).not.toHaveBeenCalled();
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });
});
