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

import { enqueueWhatsappMessage } from "./service";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  ANNOUNCE_MAX_RECIPIENTS,
  buildAnnouncementMessage,
  buildPayslipReadyMessage,
  isValidPhone,
  normalizePhone,
  notifyAnnouncement,
  notifyPayslipReady,
  MAX_ANNOUNCEMENT_BODY_LENGTH,
} from "./notify";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("normalizePhone / isValidPhone (pure)", () => {
  it("0... -> 62..., buang spasi/tanda", () => {
    expect(normalizePhone("0812-3456 789")).toBe("628123456789");
    expect(normalizePhone("+62 812 3456 789")).toBe("+628123456789");
    expect(normalizePhone("62812")).toBe("62812");
    expect(normalizePhone("  ")).toBe("");
    expect(normalizePhone("(021) 555-1234")).toBe("62215551234");
  });

  it("valid 7-16 digit", () => {
    expect(isValidPhone("0812345678")).toBe(true);
    expect(isValidPhone("123456")).toBe(false);
    expect(isValidPhone("1".repeat(17))).toBe(false);
    expect(isValidPhone("bukan-nomor")).toBe(false);
  });
});

describe("buildPayslipReadyMessage (pure)", () => {
  it("memuat nama + periode + opsional perusahaan", () => {
    const m = buildPayslipReadyMessage({
      employeeName: " Sinta ",
      periodLabel: "Januari 2026",
      companyName: "PT Maju",
    });
    expect(m).toBe(
      "*PT Maju*\nHalo Sinta, slip gaji periode Januari 2026 sudah tersedia. Silakan cek aplikasi untuk detailnya.",
    );
    expect(
      buildPayslipReadyMessage({
        employeeName: "Budi",
        periodLabel: "Feb 2026",
      }),
    ).toContain("Halo Budi, slip gaji periode Feb 2026");
  });
});

describe("buildAnnouncementMessage (pure)", () => {
  it("judul bold + badan; badan panjang dipotong + elipsis", () => {
    const m = buildAnnouncementMessage({ title: "Libur", body: "Kantor tutup." });
    expect(m).toBe("*Libur*\nKantor tutup.");
    const long = buildAnnouncementMessage({
      title: "Info",
      body: "x".repeat(MAX_ANNOUNCEMENT_BODY_LENGTH + 50),
    });
    expect(long.endsWith("…")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(
      "*Info*\n".length + MAX_ANNOUNCEMENT_BODY_LENGTH,
    );
  });
});

describe("notifyPayslipReady (mocked service)", () => {
  it("menormalkan nomor lalu enqueue sekali", async () => {
    const row = await notifyPayslipReady("u", "o", {
      phone: "0812-345-678",
      employeeName: "Sinta",
      periodLabel: "Jan 2026",
    });
    expect(row.phone).toBe("62812345678");
    expect(row.message).toContain("slip gaji periode Jan 2026");
    expect(enqueueWhatsappMessage).toHaveBeenCalledTimes(1);
  });

  it("menolak nomor invalid / nama kosong sebelum enqueue", async () => {
    await expect(
      notifyPayslipReady("u", "o", {
        phone: "12",
        employeeName: "S",
        periodLabel: "P",
      }),
    ).rejects.toThrow("tidak valid");
    await expect(
      notifyPayslipReady("u", "o", {
        phone: "0812345678",
        employeeName: " ",
        periodLabel: "P",
      }),
    ).rejects.toThrow("wajib diisi");
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });
});

describe("notifyAnnouncement (mocked service)", () => {
  it("enqueue FIFO per nomor valid, lewati invalid (samar), audit ringkas", async () => {
    const res = await notifyAnnouncement("u", "o", {
      phones: ["0811111111", "xx", "0822222222"],
      title: "Libur",
      body: "Tutup Jumat.",
    });
    expect(res.enqueued.map((r) => r.phone)).toEqual([
      "62811111111",
      "62822222222",
    ]);
    expect(res.skippedMasked).toEqual(["masked(xx)"]);
    expect(enqueueWhatsappMessage).toHaveBeenCalledTimes(2);
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "whatsapp.notify.announcement",
      metadata: { title: "Libur", enqueued: 2, skipped: 1 },
    });
  });

  it("menolak: kosong, semua invalid, over-cap, judul kosong", async () => {
    await expect(
      notifyAnnouncement("u", "o", { phones: [], title: "T", body: "B" }),
    ).rejects.toThrow("kosong");
    await expect(
      notifyAnnouncement("u", "o", { phones: ["xx"], title: "T", body: "B" }),
    ).rejects.toThrow("Tidak ada nomor");
    await expect(
      notifyAnnouncement("u", "o", {
        phones: Array.from(
          { length: ANNOUNCE_MAX_RECIPIENTS + 1 },
          (_, i) => `0812000${i}`,
        ),
        title: "T",
        body: "B",
      }),
    ).rejects.toThrow("Maksimal");
    await expect(
      notifyAnnouncement("u", "o", {
        phones: ["0812345678"],
        title: " ",
        body: "B",
      }),
    ).rejects.toThrow("wajib diisi");
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });
});
