/**
 * Generator PDF 1.4 murni tanpa dependensi eksternal untuk Rekap Rapat AI.
 * Semua teks disanitasi ke WinAnsi/ASCII aman dan offset tabel `xref` dihitung
 * tepat per-byte menggunakan `TextEncoder`.
 */

const PDF_ENCODER = new TextEncoder();

const WINANSI_CHAR_MAP: Record<string, string> = {
  "—": "--",
  "–": "-",
  "―": "--",
  "‘": "'",
  "’": "'",
  "‚": ",",
  "“": '"',
  "”": '"',
  "„": '"',
  "•": "-",
  "·": "-",
  "…": "...",
  "\u00A0": " ",
  "\t": "  ",
};

/**
 * Sanitasi teks ke karakter ASCII/WinAnsi yang aman untuk Type1 Helvetica:
 * mengganti tanda baca Unicode umum, menormalisasi diakritik Latin, dan
 * mengganti karakter di luar rentang cetak menjadi spasi/`?`.
 */
export function sanitizePdfText(input: string): string {
  let normalized = input.replace(/\r\n?/g, "\n");
  for (const [from, to] of Object.entries(WINANSI_CHAR_MAP)) {
    normalized = normalized.split(from).join(to);
  }
  normalized = normalized.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

  let out = "";
  for (const ch of normalized) {
    if (ch === "\n") {
      out += "\n";
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) {
      out += ch;
    } else if (!/\s/.test(ch)) {
      out += "?";
    } else {
      out += " ";
    }
  }
  return out;
}

function escapePdfLiteral(ascii: string): string {
  return ascii
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

/**
 * Bungkus paragraf menjadi baris dengan panjang karakter maksimum `maxChars`.
 */
export function wrapPdfLines(text: string, maxChars = 85): string[] {
  const clean = sanitizePdfText(text);
  const lines: string[] = [];
  for (const paragraph of clean.split("\n")) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      lines.push("");
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = "";
    for (const word of words) {
      if (word.length > maxChars) {
        if (current) {
          lines.push(current);
          current = "";
        }
        for (let i = 0; i < word.length; i += maxChars) {
          lines.push(word.slice(i, i + maxChars));
        }
        continue;
      }
      const next = current ? `${current} ${word}` : word;
      if (next.length <= maxChars) {
        current = next;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

interface DrawLine {
  text: string;
  font: "F1" | "F2";
  size: number;
  leading: number;
}

function formatWibPdf(date: Date): string {
  const shifted = new Date(date.getTime() + 7 * 60 * 60_000);
  return `${shifted.toISOString().replace("T", " ").slice(0, 16)} WIB`;
}

export interface MeetingRecapPdfInput {
  title: string;
  createdAt: Date;
  summary: string;
  actionItems: string[];
  transcriptExcerpt?: string;
}

/**
 * Bangun dokumen PDF 1.4 lengkap untuk hasil rekap rapat AI.
 */
export function buildMeetingRecapPdf(recap: MeetingRecapPdfInput): Uint8Array {
  const drawLines: DrawLine[] = [];

  for (const line of wrapPdfLines(recap.title, 62)) {
    drawLines.push({ text: line, font: "F2", size: 15, leading: 20 });
  }
  drawLines.push({
    text: sanitizePdfText(`Dibuat: ${formatWibPdf(recap.createdAt)}`),
    font: "F1",
    size: 9,
    leading: 16,
  });
  drawLines.push({ text: "", font: "F1", size: 10, leading: 8 });

  drawLines.push({
    text: "RINGKASAN RAPAT",
    font: "F2",
    size: 11,
    leading: 16,
  });
  for (const line of wrapPdfLines(recap.summary, 85)) {
    drawLines.push({ text: line, font: "F1", size: 10, leading: 14 });
  }

  drawLines.push({ text: "", font: "F1", size: 10, leading: 10 });
  drawLines.push({
    text: "TINDAK LANJUT (ACTION ITEMS)",
    font: "F2",
    size: 11,
    leading: 16,
  });
  if (recap.actionItems.length === 0) {
    drawLines.push({
      text: "- Tidak ada tindak lanjut khusus.",
      font: "F1",
      size: 10,
      leading: 14,
    });
  } else {
    recap.actionItems.forEach((item, idx) => {
      const wrapped = wrapPdfLines(`${idx + 1}. ${item}`, 83);
      wrapped.forEach((w, wIdx) => {
        drawLines.push({
          text: wIdx === 0 ? w : `   ${w}`,
          font: "F1",
          size: 10,
          leading: 14,
        });
      });
    });
  }

  if (recap.transcriptExcerpt?.trim()) {
    drawLines.push({ text: "", font: "F1", size: 10, leading: 10 });
    drawLines.push({
      text: "KUTIPAN TRANSKRIP",
      font: "F2",
      size: 11,
      leading: 16,
    });
    for (const line of wrapPdfLines(
      recap.transcriptExcerpt.slice(0, 1500),
      85,
    )) {
      drawLines.push({ text: line, font: "F1", size: 9, leading: 13 });
    }
  }

  // Bagi baris menjadi halaman A4 (595 x 842 pt).
  const pageStreams: string[] = [];
  let ops: string[] = [];
  let y = 785;
  const minY = 55;

  for (const line of drawLines) {
    // L13: Skip leading blank lines at the top of a page so >=61 blank lines
    // cannot drive `y < 0` and clip the next text line off-page.
    if (!line.text && ops.length === 0) {
      continue;
    }
    if (y - line.leading < minY) {
      if (ops.length > 0) {
        pageStreams.push(ops.join("\n"));
        ops = [];
      }
      y = 785;
      if (!line.text) continue;
    }
    if (line.text) {
      ops.push(
        `BT /${line.font} ${line.size} Tf 1 0 0 1 50 ${y} Tm (${escapePdfLiteral(line.text)}) Tj ET`,
      );
    }
    y -= line.leading;
  }
  if (ops.length > 0 || pageStreams.length === 0) {
    pageStreams.push(ops.join("\n"));
  }

  // Susun objek PDF:
  // 1: Catalog, 2: Pages, 3: Font F1 (Helvetica), 4: Font F2 (Helvetica-Bold),
  // lalu pasangan (Page, ContentStream) mulai dari obj 5.
  const objectBodies: string[] = [];
  const pageObjectIds: number[] = [];

  for (let i = 0; i < pageStreams.length; i++) {
    const pageObjId = 5 + i * 2;
    pageObjectIds.push(pageObjId);
  }

  objectBodies[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objectBodies[2] = `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjectIds.length} >>`;
  objectBodies[3] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objectBodies[4] =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

  pageStreams.forEach((streamText, i) => {
    const pageObjId = 5 + i * 2;
    const contentObjId = pageObjId + 1;
    const streamBytesLen = PDF_ENCODER.encode(streamText).length;
    objectBodies[pageObjId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>`;
    objectBodies[contentObjId] =
      `<< /Length ${streamBytesLen} >>\nstream\n${streamText}\nendstream`;
  });

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let totalBytes = 0;

  const pushStr = (s: string) => {
    const bytes = PDF_ENCODER.encode(s);
    chunks.push(bytes);
    totalBytes += bytes.length;
  };

  pushStr("%PDF-1.4\n");

  const totalObjects = objectBodies.length - 1;
  for (let id = 1; id <= totalObjects; id++) {
    offsets[id] = totalBytes;
    pushStr(`${id} 0 obj\n${objectBodies[id]}\nendobj\n`);
  }

  const xrefOffset = totalBytes;
  pushStr(`xref\n0 ${totalObjects + 1}\n`);
  pushStr("0000000000 65535 f \n");
  for (let id = 1; id <= totalObjects; id++) {
    const off = String(offsets[id]!).padStart(10, "0");
    pushStr(`${off} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  const out = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}
