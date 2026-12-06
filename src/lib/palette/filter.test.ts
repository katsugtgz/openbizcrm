import { describe, it, expect } from "vitest";
import {
  NAV_COMMANDS,
  PALETTE_GROUP_LIMIT,
  PALETTE_TOTAL_LIMIT,
  filterPalette,
  matchPaletteItem,
  type PaletteItem,
} from "./filter";

function record(group: PaletteItem["group"], title: string): PaletteItem {
  return { id: `${group}:${title}`, group, title, href: "/x" };
}

describe("matchPaletteItem", () => {
  const item: PaletteItem = {
    id: "Karyawan:1",
    group: "Karyawan",
    title: "Budi Santoso",
    subtitle: "EMP-001",
    href: "/karyawan/1",
  };

  it("matches empty query, case-insensitively across title+subtitle", () => {
    expect(matchPaletteItem(item, "")).toBe(true);
    expect(matchPaletteItem(item, "budi")).toBe(true);
    expect(matchPaletteItem(item, "SANTOSO")).toBe(true);
    expect(matchPaletteItem(item, "emp-001")).toBe(true);
  });

  it("requires every word (AND) but ignores order", () => {
    expect(matchPaletteItem(item, "budi santoso")).toBe(true);
    expect(matchPaletteItem(item, "santoso budi")).toBe(true);
    expect(matchPaletteItem(item, "budi siti")).toBe(false);
  });
});

describe("filterPalette", () => {
  it("returns all nav when the query is blank", () => {
    const out = filterPalette(NAV_COMMANDS, [], "  ");
    expect(out).toHaveLength(NAV_COMMANDS.length);
    expect(out[0].group).toBe("Navigasi");
  });

  it("filters nav by substring", () => {
    const out = filterPalette(NAV_COMMANDS, [], "obrol");
    expect(out.map((i) => i.title)).toEqual(["Obrolan"]);
  });

  it("caps records per group and overall", () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      record("Karyawan", `Karyawan ${i}`),
    );
    const out = filterPalette(NAV_COMMANDS, many, "karyawan");
    const recHits = out.filter((i) => i.group === "Karyawan");
    expect(recHits).toHaveLength(PALETTE_GROUP_LIMIT);
    expect(out.length).toBeLessThanOrEqual(PALETTE_TOTAL_LIMIT);
  });

  it("keeps group order: nav first, then record groups", () => {
    const records = [
      record("Proyek", "proyek alpha"),
      record("Karyawan", "karyawan beta"),
    ];
    const out = filterPalette(
      NAV_COMMANDS.filter((i) => i.title === "Proyek"),
      records,
      "proyek",
    );
    expect(out[0]).toMatchObject({ group: "Navigasi", title: "Proyek" });
    expect(out[1]).toMatchObject({ group: "Proyek", title: "proyek alpha" });
  });

  it("includes /pengaturan, /asisten, /whatsapp, and all 7 HRM routes in NAV_COMMANDS", () => {
    const hrefs = new Set(NAV_COMMANDS.map((i) => i.href));
    for (const route of [
      "/pengaturan",
      "/asisten",
      "/whatsapp",
      "/shift",
      "/wfh",
      "/kunjungan",
      "/reimbursement",
      "/kantin",
      "/rekrutmen",
      "/simpan-pinjam",
    ]) {
      expect(hrefs.has(route), `missing ${route}`).toBe(true);
    }
    expect(
      filterPalette(NAV_COMMANDS, [], "asisten").map((i) => i.href),
    ).toContain("/asisten");
    expect(
      filterPalette(NAV_COMMANDS, [], "whatsapp").map((i) => i.href),
    ).toContain("/whatsapp");
    expect(
      filterPalette(NAV_COMMANDS, [], "pengaturan").map((i) => i.href),
    ).toContain("/pengaturan");
  });
});
