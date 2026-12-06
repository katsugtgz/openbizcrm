import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./service", () => ({
  MAX_DEDUPE_KEY_LENGTH: 128,
  enqueueWhatsappMessage: vi.fn(
    async (
      _u: string,
      _o: string,
      input: { phone: string; message: string; dedupeKey?: string },
    ) => ({
      id: `row-${input.phone}`,
      orgId: _o,
      phone: input.phone,
      message: input.message,
      status: "queued",
      attempts: 0,
      lastError: null,
      sentAt: null,
      claimedAt: null,
      claimToken: null,
      dedupeKey: input.dedupeKey ?? null,
      createdAt: new Date(),
    }),
  ),
  enqueueWhatsappBatch: vi.fn(
    async (
      _u: string,
      _o: string,
      items: readonly { phone: string; message: string; dedupeKey?: string }[],
    ) =>
      items.map((input) => ({
        id: `row-${input.phone}`,
        orgId: _o,
        phone: input.phone,
        message: input.message,
        status: "queued",
        attempts: 0,
        lastError: null,
        sentAt: null,
        claimedAt: null,
        claimToken: null,
        dedupeKey: input.dedupeKey ?? null,
        createdAt: new Date(),
      })),
  ),
  maskPhone: vi.fn((p: string) => `masked(${p})`),
}));

import { enqueueWhatsappBatch, enqueueWhatsappMessage } from "./service";
import {
  ANNOUNCE_MAX_RECIPIENTS,
  buildAnnouncementMessage,
  buildLateAttendanceMessage,
  buildPayslipReadyMessage,
  buildPenaltyIssuedMessage,
  isValidPhone,
  normalizePhone,
  notifyAnnouncement,
  notifyLateAttendance,
  notifyPayslipReady,
  notifyPenaltyIssued,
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

describe("buildLateAttendanceMessage (pure)", () => {
  it("memuat nama + tanggal + opsional perusahaan", () => {
    expect(
      buildLateAttendanceMessage({
        employeeName: " Sinta ",
        date: "2026-10-19",
        companyName: "PT Maju",
      }),
    ).toBe(
      "*PT Maju*\nHalo Sinta, presensi masuk Anda tanggal 2026-10-19 tercatat terlambat.",
    );
    expect(
      buildLateAttendanceMessage({
        employeeName: "Budi",
        date: "2026-10-20",
      }),
    ).toBe(
      "Halo Budi, presensi masuk Anda tanggal 2026-10-20 tercatat terlambat.",
    );
  });
});

describe("buildPenaltyIssuedMessage (pure)", () => {
  it("memuat tingkat, poin, alasan + opsional perusahaan", () => {
    expect(
      buildPenaltyIssuedMessage({
        employeeName: " Rudi ",
        severity: "sedang",
        points: 10,
        reason: " Terlambat 3x dalam seminggu ",
        companyName: " PT Maju ",
      }),
    ).toBe(
      "*PT Maju*\nHalo Rudi, ada catatan pelanggaran baru untuk Anda.\nTingkat: Sedang\nPoin: 10\nAlasan: Terlambat 3x dalam seminggu",
    );
    expect(
      buildPenaltyIssuedMessage({
        employeeName: "Dewi",
        severity: "berat",
        points: 25,
        reason: "Mangkir",
      }),
    ).toBe(
      "Halo Dewi, ada catatan pelanggaran baru untuk Anda.\nTingkat: Berat\nPoin: 25\nAlasan: Mangkir",
    );
  });
});

describe("buildAnnouncementMessage (pure)", () => {
  it("judul bold + badan; badan panjang dipotong + elipsis", () => {
    const m = buildAnnouncementMessage({
      title: "Libur",
      body: "Kantor tutup.",
    });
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

describe("notifyLateAttendance (mocked service)", () => {
  it("menormalkan nomor lalu enqueue sekali", async () => {
    const row = await notifyLateAttendance("u", "o", {
      phone: "0812-345-678",
      employeeName: "Sinta",
      date: "2026-10-19",
      companyName: "PT Maju",
    });
    expect(row.phone).toBe("62812345678");
    expect(row.message).toBe(
      "*PT Maju*\nHalo Sinta, presensi masuk Anda tanggal 2026-10-19 tercatat terlambat.",
    );
    expect(enqueueWhatsappMessage).toHaveBeenCalledTimes(1);
  });

  it("menolak nomor invalid / field kosong sebelum enqueue", async () => {
    await expect(
      notifyLateAttendance("u", "o", {
        phone: "12",
        employeeName: "S",
        date: "2026-10-19",
      }),
    ).rejects.toThrow("tidak valid");
    await expect(
      notifyLateAttendance("u", "o", {
        phone: "0812345678",
        employeeName: " ",
        date: "2026-10-19",
      }),
    ).rejects.toThrow("wajib diisi");
    await expect(
      notifyLateAttendance("u", "o", {
        phone: "0812345678",
        employeeName: "S",
        date: " ",
      }),
    ).rejects.toThrow("wajib diisi");
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });
});

describe("notifyPenaltyIssued (mocked service)", () => {
  it("menormalkan nomor lalu enqueue sekali", async () => {
    const row = await notifyPenaltyIssued("u", "o", {
      phone: "+62 812-345-678",
      employeeName: "Rudi",
      severity: "ringan",
      points: 5,
      reason: "Terlambat 3x",
      companyName: "PT Maju",
    });
    expect(row.phone).toBe("+62812345678");
    expect(row.message).toBe(
      "*PT Maju*\nHalo Rudi, ada catatan pelanggaran baru untuk Anda.\nTingkat: Ringan\nPoin: 5\nAlasan: Terlambat 3x",
    );
    expect(enqueueWhatsappMessage).toHaveBeenCalledTimes(1);
  });

  it("menolak nomor invalid / field kosong sebelum enqueue", async () => {
    await expect(
      notifyPenaltyIssued("u", "o", {
        phone: "abc",
        employeeName: "R",
        severity: "ringan",
        points: 5,
        reason: "Alasan",
      }),
    ).rejects.toThrow("tidak valid");
    await expect(
      notifyPenaltyIssued("u", "o", {
        phone: "0812345678",
        employeeName: " ",
        severity: "ringan",
        points: 5,
        reason: "Alasan",
      }),
    ).rejects.toThrow("wajib diisi");
    await expect(
      notifyPenaltyIssued("u", "o", {
        phone: "0812345678",
        employeeName: "R",
        severity: "ringan",
        points: 5,
        reason: " ",
      }),
    ).rejects.toThrow("wajib diisi");
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });
});

describe("notifyAnnouncement (mocked service)", () => {
  it("enqueue batch atomik FIFO, dedupe +62/08, lewati invalid (samar), audit ringkas (M22)", async () => {
    const res = await notifyAnnouncement("u", "o", {
      phones: ["0811111111", "+62811111111", "xx", "0822222222"],
      title: "Libur",
      body: "Tutup Jumat.",
    });
    expect(res.enqueued.map((r) => r.phone)).toEqual([
      "62811111111",
      "62822222222",
    ]);
    expect(res.skippedMasked).toEqual(["masked(xx)"]);
    expect(enqueueWhatsappBatch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(enqueueWhatsappBatch).mock.calls[0]?.[3]).toMatchObject({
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
    expect(enqueueWhatsappBatch).not.toHaveBeenCalled();
  });

  it("meneruskan dedupeKey dan dedupePrefix tanpa memotong akhiran nomor saat prefix panjang (M22)", async () => {
    await notifyPayslipReady("u", "o", {
      phone: "0812345678",
      employeeName: "Sinta",
      periodLabel: "Jan 2026",
      dedupeKey: "payslip:2026-1:e1",
    });
    expect(enqueueWhatsappMessage).toHaveBeenLastCalledWith("u", "o", {
      phone: "62812345678",
      message: expect.stringContaining("Jan 2026"),
      dedupeKey: "payslip:2026-1:e1",
    });

    await notifyAnnouncement("u", "o", {
      phones: ["0811111111", "0822222222"],
      title: "Libur",
      body: "Tutup.",
      dedupePrefix: "ann:ann-1",
    });
    expect(enqueueWhatsappBatch).toHaveBeenLastCalledWith(
      "u",
      "o",
      [
        {
          phone: "62811111111",
          message: "*Libur*\nTutup.",
          dedupeKey: "ann:ann-1:62811111111",
        },
        {
          phone: "62822222222",
          message: "*Libur*\nTutup.",
          dedupeKey: "ann:ann-1:62822222222",
        },
      ],
      expect.any(Object),
    );

    const longPrefix = `ann:${"x".repeat(140)}`;
    await notifyAnnouncement("u", "o", {
      phones: ["+62811111111", "0822222222"],
      title: "Libur",
      body: "Tutup.",
      dedupePrefix: longPrefix,
    });
    const lastItems = vi.mocked(enqueueWhatsappBatch).mock.calls.at(-1)?.[2];
    expect(lastItems?.[0]?.dedupeKey?.length).toBeLessThanOrEqual(128);
    expect(lastItems?.[1]?.dedupeKey?.length).toBeLessThanOrEqual(128);
    expect(lastItems?.[0]?.dedupeKey).toMatch(/:62811111111$/);
    expect(lastItems?.[1]?.dedupeKey).toMatch(/:62822222222$/);
    expect(lastItems?.[0]?.dedupeKey).not.toBe(lastItems?.[1]?.dedupeKey);
  });
});
