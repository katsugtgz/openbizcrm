import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigError } from "./provider";

const mocks = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  requireOrgRole: vi.fn(async () => ({ role: "member" as const })),
  recordAudit: vi.fn(async () => ({})),
}));

vi.mock("@/lib/org-scope", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/org-scope")>("@/lib/org-scope");
  return {
    ...actual,
    requireOrgRole: mocks.requireOrgRole,
  };
});

vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: mocks.recordAudit,
}));

vi.mock("@/db", () => ({
  db: {
    transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        insert: () => ({
          values: (row: Record<string, unknown>) => ({
            returning: async () => {
              const saved = {
                id: "recap-1",
                createdAt: new Date("2026-12-04T03:00:00Z"),
                ...row,
              };
              mocks.inserted.push(saved);
              return [saved];
            },
          }),
        }),
      }),
  },
}));

import {
  generateMeetingRecap,
  MAX_RECAP_TITLE_LENGTH,
  MAX_RECAP_TRANSCRIPT_LENGTH,
  parseRecapModelOutput,
  validateRecapInput,
} from "./recap";

describe("ai meeting recap (pure + mocked DB)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.inserted.length = 0;
  });

  it("validates title, transcript, and duration bounds", () => {
    expect(() =>
      validateRecapInput({ title: "  ", transcript: "isi" }),
    ).toThrow("Judul rapat");
    expect(() =>
      validateRecapInput({
        title: "a".repeat(MAX_RECAP_TITLE_LENGTH + 1),
        transcript: "isi",
      }),
    ).toThrow(String(MAX_RECAP_TITLE_LENGTH));
    expect(() =>
      validateRecapInput({ title: "Rapat", transcript: "   " }),
    ).toThrow("Transkrip");
    expect(() =>
      validateRecapInput({
        title: "Rapat",
        transcript: "a".repeat(MAX_RECAP_TRANSCRIPT_LENGTH + 1),
      }),
    ).toThrow(String(MAX_RECAP_TRANSCRIPT_LENGTH));
    expect(() =>
      validateRecapInput({
        title: "Rapat",
        transcript: "Ok",
        audioDurationSec: -5,
      }),
    ).toThrow("Durasi");

    expect(
      validateRecapInput({
        title: "  Rapat Q4 ",
        transcript: " Pembahasan target ",
        audioDurationSec: 120,
      }),
    ).toEqual({
      title: "Rapat Q4",
      transcript: "Pembahasan target",
      audioDurationSec: 120,
    });
  });

  it("parses JSON response (with or without code fences) and falls back cleanly on plain text", () => {
    const jsonRes = parseRecapModelOutput(
      '```json\n{"ringkasan":"Penjualan naik 20%.","poinPenting":["Outlet Bandung memimpin"],"tindakLanjut":["Tambah stok kopi","Audit kas"]}\n```',
    );
    expect(jsonRes.summary).toContain("Penjualan naik 20%.");
    expect(jsonRes.summary).toContain("- Outlet Bandung memimpin");
    expect(jsonRes.actionItems).toEqual(["Tambah stok kopi", "Audit kas"]);

    const plainRes = parseRecapModelOutput(
      "Ringkasan umum rapat.\n- Kirim faktur\n2. Hubungi klien",
    );
    expect(plainRes.summary).toContain("Ringkasan umum rapat.");
    expect(plainRes.actionItems).toEqual(["Kirim faktur", "Hubungi klien"]);
  });

  it("throws ConfigError before writing to DB when AI_GATEWAY_URL is unset", async () => {
    const prev = process.env.AI_GATEWAY_URL;
    delete process.env.AI_GATEWAY_URL;
    try {
      await expect(
        generateMeetingRecap("u-1", "o-1", {
          title: "Rapat Mingguan",
          transcript: "Budi: Kita bahas target.",
        }),
      ).rejects.toThrow(ConfigError);
      expect(mocks.inserted).toHaveLength(0);
    } finally {
      if (prev !== undefined) process.env.AI_GATEWAY_URL = prev;
    }
  });

  it("persists recap and audit record when AI completer succeeds", async () => {
    const row = await generateMeetingRecap(
      "u-1",
      "o-1",
      {
        title: "Rapat Operasional",
        transcript: "Sari: Stok aman untuk minggu ini.",
        audioDurationSec: 45,
      },
      {
        getConfig: () => ({
          baseURL: "https://gw.example/v1",
          model: "gpt-4o-mini",
        }),
        complete: async () =>
          JSON.stringify({
            ringkasan: "Stok operasional dinyatakan aman.",
            poinPenting: ["Gudang siap kirim"],
            tindakLanjut: ["Pantau pengiriman Senin"],
          }),
      },
    );

    expect(row.title).toBe("Rapat Operasional");
    expect(row.summary).toContain("Stok operasional dinyatakan aman.");
    expect(row.actionItems).toEqual(["Pantau pengiriman Senin"]);
    expect(row.audioDurationSec).toBe(45);
    expect(mocks.inserted).toHaveLength(1);
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ai.recap.create",
        entity: "ai_meeting_recap",
      }),
      expect.anything(),
    );
  });
});
