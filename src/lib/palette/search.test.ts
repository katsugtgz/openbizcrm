import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireOrgRole: vi.fn(),
  listEmployees: vi.fn(),
  listContacts: vi.fn(),
  listCompanies: vi.fn(),
  listDeals: vi.fn(),
  listProjects: vi.fn(),
}));

vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: mocks.requireOrgRole,
}));

vi.mock("@/lib/repos/hrm-repo", () => ({
  listEmployees: mocks.listEmployees,
}));

vi.mock("@/lib/repos/crm-repo", () => ({
  listContacts: mocks.listContacts,
  listCompanies: mocks.listCompanies,
}));

vi.mock("@/lib/deals/service", () => ({
  listDeals: mocks.listDeals,
}));

vi.mock("@/lib/repos/project-repo", () => ({
  listProjects: mocks.listProjects,
}));

import { OrgScopeError } from "@/lib/org-scope";
import { PALETTE_GROUP_LIMIT, PALETTE_GROUP_ORDER } from "./filter";
import { searchPaletteRecords } from "./search";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

function clearRepoData() {
  mocks.listEmployees.mockResolvedValue([]);
  mocks.listContacts.mockResolvedValue([]);
  mocks.listCompanies.mockResolvedValue([]);
  mocks.listDeals.mockResolvedValue([]);
  mocks.listProjects.mockResolvedValue([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgRole.mockResolvedValue({ role: "member" });
  clearRepoData();
});

describe("searchPaletteRecords", () => {
  it("enforces member auth scope before querying any repository", async () => {
    mocks.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("NO_MEMBERSHIP", "Anda bukan anggota organisasi ini."),
    );

    await expect(
      searchPaletteRecords(USER_ID, ORG_ID, "budi"),
    ).rejects.toThrow(OrgScopeError);

    expect(mocks.requireOrgRole).toHaveBeenCalledWith(
      USER_ID,
      ORG_ID,
      "member",
    );
    expect(mocks.listEmployees).not.toHaveBeenCalled();
    expect(mocks.listContacts).not.toHaveBeenCalled();
    expect(mocks.listCompanies).not.toHaveBeenCalled();
    expect(mocks.listDeals).not.toHaveBeenCalled();
    expect(mocks.listProjects).not.toHaveBeenCalled();
  });

  it("checks membership then returns [] without querying repos for blank queries", async () => {
    await expect(searchPaletteRecords(USER_ID, ORG_ID, "   ")).resolves.toEqual(
      [],
    );

    expect(mocks.requireOrgRole).toHaveBeenCalledWith(
      USER_ID,
      ORG_ID,
      "member",
    );
    expect(mocks.listEmployees).not.toHaveBeenCalled();
    expect(mocks.listContacts).not.toHaveBeenCalled();
    expect(mocks.listCompanies).not.toHaveBeenCalled();
    expect(mocks.listDeals).not.toHaveBeenCalled();
    expect(mocks.listProjects).not.toHaveBeenCalled();
  });

  it("passes orgId and capped fetch limit 50 to all five entity repositories", async () => {
    await searchPaletteRecords(USER_ID, ORG_ID, "alfa");

    expect(mocks.listEmployees).toHaveBeenCalledWith(ORG_ID, { limit: 50 });
    expect(mocks.listContacts).toHaveBeenCalledWith(ORG_ID, undefined, 50);
    expect(mocks.listCompanies).toHaveBeenCalledWith(ORG_ID, 50);
    expect(mocks.listDeals).toHaveBeenCalledWith(ORG_ID, undefined, 50);
    expect(mocks.listProjects).toHaveBeenCalledWith(ORG_ID, 50);
  });

  it("maps entity shapes, matches title/subtitle, orders by PALETTE_GROUP_ORDER, and caps each group at 5", async () => {
    mocks.listEmployees.mockResolvedValue([
      { id: "e1", name: "Budi Santoso", employeeNo: "EMP-ALFA-1" },
      { id: "e2", name: "Siti Aminah", employeeNo: "EMP-002" },
    ]);
    mocks.listContacts.mockResolvedValue([
      { id: "c1", name: "Alfa Kontak", position: null },
    ]);
    mocks.listCompanies.mockResolvedValue([
      { id: "co1", name: "PT Alfa Raya", industry: "Teknologi" },
    ]);
    mocks.listDeals.mockResolvedValue([
      { id: "d1", title: "Deal Alfa", value: 1_500_000 },
    ]);
    mocks.listProjects.mockResolvedValue(
      Array.from({ length: 7 }, (_, i) => ({
        id: `p${i + 1}`,
        name: `Proyek Alfa ${i + 1}`,
        code: `PRJ-00${i + 1}`,
      })),
    );

    const out = await searchPaletteRecords(USER_ID, ORG_ID, "alfa");

    expect(out).toEqual([
      {
        id: "Karyawan:e1",
        group: "Karyawan",
        title: "Budi Santoso",
        subtitle: "EMP-ALFA-1",
        href: "/karyawan/e1",
      },
      {
        id: "Kontak:c1",
        group: "Kontak",
        title: "Alfa Kontak",
        subtitle: undefined,
        href: "/crm",
      },
      {
        id: "Perusahaan:co1",
        group: "Perusahaan",
        title: "PT Alfa Raya",
        subtitle: "Teknologi",
        href: "/crm/perusahaan",
      },
      {
        id: "Deal:d1",
        group: "Deal",
        title: "Deal Alfa",
        subtitle: "Rp1.500.000",
        href: "/crm/d1",
      },
      ...Array.from({ length: PALETTE_GROUP_LIMIT }, (_, i) => ({
        id: `Proyek:p${i + 1}`,
        group: "Proyek",
        title: `Proyek Alfa ${i + 1}`,
        subtitle: `PRJ-00${i + 1}`,
        href: `/proyek/p${i + 1}`,
      })),
    ]);

    const seenGroups = out.map((item) => item.group);
    const distinctGroups = seenGroups.filter(
      (g, i) => i === 0 || seenGroups[i - 1] !== g,
    );
    expect(distinctGroups).toEqual(
      PALETTE_GROUP_ORDER.filter((g) => g !== "Navigasi"),
    );
  });
});
