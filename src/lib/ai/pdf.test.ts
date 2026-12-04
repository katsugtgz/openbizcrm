import { describe, expect, it } from "vitest";
import { buildMeetingRecapPdf, sanitizePdfText, wrapPdfLines } from "./pdf";

describe("ai meeting recap PDF generator (pure)", () => {
  it("sanitizes Unicode punctuation and emojis safely to WinAnsi/ASCII", () => {
    const clean = sanitizePdfText(
      "Rapat Q4 — evaluasi “target” & tindak lanjut • selesai… 🎉",
    );
    expect(clean).toBe(
      'Rapat Q4 -- evaluasi "target" & tindak lanjut - selesai... ?',
    );
  });

  it("wraps long lines and hard-wraps unbroken tokens", () => {
    const lines = wrapPdfLines("satu dua tiga empat lima enam", 12);
    expect(lines.every((l) => l.length <= 12)).toBe(true);
    const hard = wrapPdfLines("a".repeat(25), 10);
    expect(hard).toEqual(["aaaaaaaaaa", "aaaaaaaaaa", "aaaaa"]);
  });

  it("produces valid PDF 1.4 with exact TextEncoder byte offsets in xref", () => {
    const bytes = buildMeetingRecapPdf({
      title: "Rapat Mingguan — Produk & Sales (Tim #1)",
      createdAt: new Date("2026-12-04T03:00:00.000Z"),
      summary:
        "Tim membahas pencapaian target Q4 (120% tercapai) dan rencana peluncuran fitur baru.\nKendala logistik sudah ditangani.",
      actionItems: [
        "Finalisasi kontrak vendor sebelum Jumat",
        "Kirim proposal harga ke PT Nusantara (revisi #2)",
      ],
      transcriptExcerpt: "Pembicara 1: Kita mulai rapat hari ini…",
    });

    const decoder = new TextDecoder("latin1");
    const text = decoder.decode(bytes);

    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("Rapat Mingguan -- Produk & Sales \\(Tim #1\\)");

    // Parse startxref and verify every xref byte offset lands on `<id> 0 obj`!
    const startXrefMatch = /startxref\n(\d+)\n%%EOF/.exec(text);
    expect(startXrefMatch).not.toBeNull();
    const xrefOffset = Number(startXrefMatch![1]);
    expect(decoder.decode(bytes.slice(xrefOffset, xrefOffset + 4))).toBe(
      "xref",
    );

    const xrefSection = text.slice(xrefOffset);
    const entryMatches = [...xrefSection.matchAll(/^(\d{10}) 00000 n $/gm)];
    expect(entryMatches.length).toBeGreaterThanOrEqual(6);
    entryMatches.forEach((m, idx) => {
      const offset = Number(m[1]);
      const objHeader = decoder.decode(bytes.slice(offset, offset + 12));
      expect(objHeader.startsWith(`${idx + 1} 0 obj\n`)).toBe(true);
    });
  });

  it("paginates cleanly when action items span multiple pages", () => {
    const bytes = buildMeetingRecapPdf({
      title: "Rapat Panjang Multi Halaman",
      createdAt: new Date("2026-12-04T03:00:00.000Z"),
      summary: "Ringkasan singkat.",
      actionItems: Array.from(
        { length: 70 },
        (_, i) =>
          `Tindak lanjut nomor ${i + 1}: verifikasi dokumen dan pengiriman.`,
      ),
    });
    const text = new TextDecoder("latin1").decode(bytes);
    expect(text).toContain("/Count 2");
  });
});
