import { describe, it, expect } from "vitest";
import { getNavCommands } from "@/lib/nav-manifest";
import {
  NAV_COMMANDS,
  PALETTE_GROUP_LIMIT,
  PALETTE_GROUP_ORDER,
  PALETTE_TOTAL_LIMIT,
  combinePaletteResults,
  filterPalette,
  filterRecordsByGroup,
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

  it("derives NAV_COMMANDS directly from nav-manifest", () => {
    expect(NAV_COMMANDS).toEqual(getNavCommands());
  });
});

describe("filterRecordsByGroup", () => {
  it("groups matching records in PALETTE_GROUP_ORDER and caps each group", () => {
    const records = [
      record("Proyek", "alpha satu"),
      ...Array.from({ length: 7 }, (_, i) => record("Karyawan", `alpha ${i}`)),
      record("Deal", "alpha deal"),
    ];
    const out = filterRecordsByGroup(records, "alpha");
    const groupOrder = out.map((i) => i.group);
    expect(
      groupOrder.filter((g, i) => i === 0 || groupOrder[i - 1] !== g),
    ).toEqual(
      PALETTE_GROUP_ORDER.filter((g) =>
        ["Karyawan", "Deal", "Proyek"].includes(g),
      ),
    );
    expect(out.filter((i) => i.group === "Karyawan")).toHaveLength(
      PALETTE_GROUP_LIMIT,
    );
  });
});

describe("combinePaletteResults", () => {
  it("filters nav items only and preserves pre-filtered server records without re-filtering", () => {
    const prefiltered: PaletteItem[] = [
      {
        id: "Karyawan:1",
        group: "Karyawan",
        title: "Catatan Non-Matching",
        subtitle: "tetap dipertahankan",
        href: "/karyawan/1",
      },
    ];
    const out = combinePaletteResults(NAV_COMMANDS, prefiltered, "obrol");
    expect(out.map((i) => i.id)).toEqual(["Navigasi:/obrolan", "Karyawan:1"]);
  });

  it("enforces PALETTE_TOTAL_LIMIT across nav and pre-filtered records", () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      record("Karyawan", `Item ${i}`),
    );
    const out = combinePaletteResults(NAV_COMMANDS, many, "");
    expect(out).toHaveLength(PALETTE_TOTAL_LIMIT);
    expect(out[0].group).toBe("Navigasi");
  });
});
