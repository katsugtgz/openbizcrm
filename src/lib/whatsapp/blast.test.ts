import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./service", () => ({
  enqueueWhatsappMessage: vi.fn(
    async (_u: string, _o: string, input: { phone: string; message: string }) => ({
      id: `row-${input.phone}`,
      orgId: _o,
      phone: input.phone,
      message: input.message,
      status: "queued",
      attempts: 0,
      lastError: null,
      sentAt: null,
      claimedAt: null,
      createdAt: new Date(),
    }),
  ),
  maskPhone: vi.fn((p: string) => `masked(${p})`),
}));

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: vi.fn(async () => ({})),
}));

vi.mock("@/lib/org-scope", () => ({
  requireOrgRole: vi.fn(async () => ({ role: "admin" as const })),
}));

import { enqueueWhatsappMessage } from "./service";
import { recordAudit } from "@/lib/repos/audit-repo";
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
  it("enqueue FIFO semua penerima + audit samar", async () => {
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
    expect(enqueueWhatsappMessage).toHaveBeenCalledTimes(2);
    // Pesan di-trim sebelum antre.
    expect(vi.mocked(enqueueWhatsappMessage).mock.calls[0]?.[2]).toEqual({
      phone: "+6281",
      message: "Promo!",
    });
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "whatsapp.blast.send",
      metadata: {
        count: 2,
        ratePerMinute: BLAST_DEFAULT_RATE_PER_MINUTE,
        intervalMs: 3000,
        phones: ["masked(+6281)", "masked(+6282)"],
      },
    });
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
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });
});
