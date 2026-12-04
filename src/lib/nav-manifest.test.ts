import { describe, expect, it } from "vitest";
import {
  NAV_GROUPS,
  findActiveNav,
  getNavCommands,
  isNavItemActive,
} from "./nav-manifest";

describe("NAV_GROUPS", () => {
  it("defines the 5 workspace groups and all 20 navigation items", () => {
    expect(NAV_GROUPS.map((g) => g.title)).toEqual([
      "Utama",
      "SDM & Tim",
      "Operasi & Penjualan",
      "Keuangan",
      "Ruang Kerja",
    ]);

    const items = NAV_GROUPS.flatMap((g) => g.items);
    expect(items).toHaveLength(20);
    expect(items.find((i) => i.label === "Pengaturan")).toMatchObject({
      href: "#",
      soon: true,
    });
  });
});

describe("getNavCommands", () => {
  it("returns the 19 active routes and excludes soon/# placeholders", () => {
    const commands = getNavCommands();
    expect(commands).toHaveLength(19);
    expect(commands.some((c) => c.href === "#" || c.title === "Pengaturan")).toBe(
      false,
    );

    for (const cmd of commands) {
      expect(cmd.id).toBe(`Navigasi:${cmd.href}`);
      expect(cmd.group).toBe("Navigasi");
    }

    expect(new Set(commands.map((c) => c.id)).size).toBe(commands.length);
    expect(new Set(commands.map((c) => c.href)).size).toBe(commands.length);
  });

  it("preserves palette subtitles only on items that define them", () => {
    const byHref = new Map(getNavCommands().map((c) => [c.href, c]));
    expect(byHref.get("/penalti")?.subtitle).toBe("HRM");
    expect(byHref.get("/pos")?.subtitle).toBe("Kasir");
    expect(byHref.get("/obrolan")?.subtitle).toBe("Chat tim");
    expect(byHref.get("/cloud")?.subtitle).toBe("Drive");
    expect("subtitle" in byHref.get("/dashboard")!).toBe(false);
  });
});

describe("isNavItemActive & findActiveNav", () => {
  const crmItem = NAV_GROUPS.flatMap((g) => g.items).find(
    (i) => i.href === "/crm",
  )!;
  const settingsItem = NAV_GROUPS.flatMap((g) => g.items).find(
    (i) => i.label === "Pengaturan",
  )!;

  it("returns false/null for null, unknown paths, and soon/# items", () => {
    expect(isNavItemActive(null, crmItem)).toBe(false);
    expect(isNavItemActive("/pengaturan", settingsItem)).toBe(false);
    expect(isNavItemActive("#", settingsItem)).toBe(false);
    expect(findActiveNav(null)).toBeNull();
    expect(findActiveNav("/tidak-dikenal")).toBeNull();
  });

  it("matches exact routes and nested sub-routes without sibling prefix leaks", () => {
    expect(isNavItemActive("/crm", crmItem)).toBe(true);
    expect(isNavItemActive("/crm/123", crmItem)).toBe(true);
    expect(isNavItemActive("/crm-extra", crmItem)).toBe(false);

    expect(findActiveNav("/crm")).toMatchObject({
      group: "Operasi & Penjualan",
      item: { label: "CRM", href: "/crm" },
    });
    expect(findActiveNav("/akuntansi/jurnal")).toMatchObject({
      group: "Keuangan",
      item: { label: "Akuntansi", href: "/akuntansi" },
    });
    expect(findActiveNav("/crm-extra")).toBeNull();
  });
});
