import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import {
  render,
  screen,
  within,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import type { Employee } from "@/lib/repos/hrm-repo";
import type { PenaltyRow } from "@/lib/penalty/service";

/**
 * Characterization checks for the employee detail page, the employee form and
 * the penalty page. They pin what the user sees per role (pay, bank and
 * WhatsApp only for admin/owner or the employee themselves), the form's
 * defaults, and what reaches the server action. Server reads touch the
 * database, so they are replaced by spies.
 */
type Option = { id: string; label: string };
const wire = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionIds: vi.fn(),
  requireOrgRole: vi.fn(),
  getEmployee: vi.fn(),
  listEmployees: vi.fn(),
  listPenalties: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => null,
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT;${url}`);
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/auth", () => ({
  session: { getSession: wire.getSession, signOut: vi.fn() },
}));
vi.mock("@/lib/auth/ids", () => ({
  resolveSessionIds: wire.resolveSessionIds,
}));
vi.mock("@/lib/org-scope", async (importOriginal) => ({
  // hasRole stays real: the pay-visibility rule in the page is under test.
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: wire.requireOrgRole,
}));
vi.mock("@/lib/repos/hrm-repo", () => ({
  getEmployee: wire.getEmployee,
  listEmployees: wire.listEmployees,
}));
vi.mock("@/lib/penalty/service", () => ({
  PENALTY_LIST_LIMIT: 200,
  listPenalties: wire.listPenalties,
}));
// The penalty form carries a server action and a radix Select; only the
// employee options the page hands to it matter here.
vi.mock("@/app/(app)/penalti/issue-form", async () => {
  const { createElement } = await import("react");
  return {
    IssuePenaltyForm: ({ employees }: { employees: Option[] }) =>
      createElement(
        "ul",
        { "aria-label": "Opsi karyawan form penalti" },
        employees.map((e) => createElement("li", { key: e.id }, e.label)),
      ),
  };
});

import KaryawanDetailPage from "@/app/(app)/karyawan/[id]/page";
import { EmployeeForm } from "@/app/(app)/karyawan/employee-form";
import PenaltiPage from "@/app/(app)/penalti/page";

const USER = {
  id: "user_workos_1",
  email: "budi@contoh.co.id",
  firstName: "Budi",
  lastName: "Owner",
  sessionId: "sess-1",
  organizationId: "org_workos_1",
};
const SELF = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";

const EMPLOYEE: Employee = {
  id: "33333333-3333-4333-8333-333333333333",
  orgId: ORG,
  branchId: null,
  userId: "44444444-4444-4444-8444-444444444444",
  departmentId: null,
  positionId: null,
  employeeNo: "EMP-001",
  name: "Budi Santoso",
  status: "active",
  taxStatus: "TK1",
  baseSalary: 5000000,
  bankName: "BCA",
  bankAccount: "1234567890",
  phone: "081234567890",
  waNotifyOptIn: true,
  hireDate: "2024-01-15",
  createdAt: new Date("2024-01-15T00:00:00Z"),
};
const LINKED_USER = EMPLOYEE.userId as string;

const MEMBERS = [
  { id: "u-ani", name: "Ani", email: "ani@contoh.co.id" },
  { id: "u-budi", name: null, email: "budi@contoh.co.id" },
];

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement;
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const optionLabels = (label: string) =>
  within(field(label) as HTMLSelectElement)
    .getAllByRole("option")
    .map((o) => o.textContent);
// Nilai sel di kanan label baris pada kartu detail karyawan.
const rowValue = (label: string) => {
  const value = screen.getByText(label).nextElementSibling;
  if (!value) throw new Error(`no value cell next to "${label}"`);
  return value.textContent;
};
const statusBadge = () => document.querySelector('[data-slot="badge"]');
const headerCells = () =>
  within(screen.getAllByRole("row")[0])
    .getAllByRole("columnheader")
    .map((c) => c.textContent);
// Ikon dan nada pada kartu statistik: kelas pembungkus ikon + nama ikon.
const statIcon = (label: string) => {
  const wrapper = screen.getByText(label).parentElement;
  const icon = wrapper?.querySelector("span[aria-hidden]") ?? null;
  if (!icon) throw new Error(`no icon next to "${label}"`);
  return icon;
};

function signIn({ role = "member", userId = SELF } = {}) {
  wire.getSession.mockResolvedValue(USER);
  wire.resolveSessionIds.mockResolvedValue({ userId, orgId: ORG });
  wire.requireOrgRole.mockResolvedValue({ role });
}

// jsdom tidak menyediakan ResizeObserver; Checkbox radix memanggilnya saat mount.
beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("karyawan detail page", () => {
  async function renderPage(id = EMPLOYEE.id) {
    return render(
      await KaryawanDetailPage({ params: Promise.resolve({ id }) }),
    );
  }

  it.each(["admin", "owner"])(
    "shows pay, bank and WhatsApp to an %s",
    async (role) => {
      signIn({ role });
      wire.getEmployee.mockResolvedValue(EMPLOYEE);
      await renderPage();

      expect(
        screen.getByRole("heading", { level: 1, name: EMPLOYEE.name }),
      ).toBeInTheDocument();
      expect(rowValue("No. Karyawan")).toBe("EMP-001");
      expect(rowValue("Status Pajak (TER)")).toBe("TK/1");
      expect(rowValue("Gaji Pokok")).toBe("Rp5.000.000");
      expect(rowValue("Tanggal Masuk")).toBe("2024-01-15");
      expect(rowValue("Rekening")).toBe("BCA 1234567890");
      expect(rowValue("No. WhatsApp")).toBe("081234567890");
      expect(rowValue("Notifikasi WA")).toBe("Aktif");
    },
  );

  it("hides pay, bank and WhatsApp from another member, keeps the directory data", async () => {
    signIn({ role: "member" });
    wire.getEmployee.mockResolvedValue(EMPLOYEE);
    await renderPage();

    expect(screen.getByText(EMPLOYEE.name)).toBeInTheDocument();
    expect(rowValue("Gaji Pokok")).toBe("—");
    expect(rowValue("Rekening")).toBe("—");
    expect(rowValue("No. WhatsApp")).toBe("—");
    expect(screen.queryByText("Rp5.000.000")).toBeNull();
    expect(screen.queryByText(/1234567890/)).toBeNull();
    expect(rowValue("No. Karyawan")).toBe("EMP-001");
    expect(rowValue("Status Pajak (TER)")).toBe("TK/1");
  });

  it("shows pay, bank and WhatsApp to the employee themselves even as a member", async () => {
    signIn({ role: "member", userId: LINKED_USER });
    wire.getEmployee.mockResolvedValue(EMPLOYEE);
    await renderPage();

    expect(rowValue("Gaji Pokok")).toBe("Rp5.000.000");
    expect(rowValue("Rekening")).toBe("BCA 1234567890");
    expect(rowValue("No. WhatsApp")).toBe("081234567890");
  });

  it("shows a dash where optional data is missing", async () => {
    signIn({ role: "admin" });
    wire.getEmployee.mockResolvedValue({
      ...EMPLOYEE,
      bankName: "BRI",
      bankAccount: null,
      phone: null,
      hireDate: null,
      waNotifyOptIn: false,
    });
    await renderPage();

    // Bank tanpa nomor rekening: tanpa spasi tertinggal.
    expect(rowValue("Rekening")).toBe("BRI");
    expect(rowValue("No. WhatsApp")).toBe("—");
    expect(rowValue("Tanggal Masuk")).toBe("—");
    expect(rowValue("Notifikasi WA")).toBe("Nonaktif");

    cleanup();
    wire.getEmployee.mockResolvedValue({ ...EMPLOYEE, bankName: null });
    await renderPage();
    expect(rowValue("Rekening")).toBe("—");
  });

  it.each([
    ["active", "Aktif", "success"],
    ["resigned", "Resign", "neutral"],
    ["suspended", "Ditangguhkan", "destructive"],
    // Status di luar daftar: tampilkan apa adanya, badge netral.
    ["magang", "magang", "neutral"],
  ] as const)(
    "maps status %s to label %s and badge variant %s",
    async (status, label, variant) => {
      signIn({ role: "member" });
      wire.getEmployee.mockResolvedValue({
        ...EMPLOYEE,
        status: status as Employee["status"],
      });
      await renderPage();

      expect(statusBadge()).toHaveTextContent(label);
      expect(statusBadge()).toHaveAttribute("data-variant", variant);
    },
  );

  it("links back to the directory and to the edit page", async () => {
    signIn({ role: "member" });
    wire.getEmployee.mockResolvedValue(EMPLOYEE);
    await renderPage();

    expect(screen.getByRole("link", { name: "Kembali" })).toHaveAttribute(
      "href",
      "/karyawan",
    );
    expect(screen.getByRole("link", { name: "Edit" })).toHaveAttribute(
      "href",
      `/karyawan/${EMPLOYEE.id}/edit`,
    );
  });

  it("gates: signed out goes to /login before any lookup", async () => {
    wire.getSession.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT;/login");
    expect(wire.resolveSessionIds).not.toHaveBeenCalled();
    expect(wire.getEmployee).not.toHaveBeenCalled();
  });

  it("gates: a session without an organisation goes to /dashboard", async () => {
    signIn();
    wire.resolveSessionIds.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT;/dashboard");
    expect(wire.getEmployee).not.toHaveBeenCalled();
  });

  it("reads the employee scoped to the organisation after a member role check", async () => {
    signIn({ role: "member" });
    wire.getEmployee.mockResolvedValue(EMPLOYEE);
    await renderPage("00000000-0000-4000-8000-000000000099");

    expect(wire.getSession).toHaveBeenCalledTimes(1);
    expect(wire.requireOrgRole).toHaveBeenCalledWith(SELF, ORG, "member");
    expect(wire.getEmployee).toHaveBeenCalledWith(
      ORG,
      "00000000-0000-4000-8000-000000000099",
    );
  });

  it("gates: an unknown employee id is a 404", async () => {
    signIn({ role: "admin" });
    wire.getEmployee.mockResolvedValue(null);
    await expect(
      renderPage("00000000-0000-4000-8000-000000000088"),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(wire.getEmployee).toHaveBeenCalledWith(
      ORG,
      "00000000-0000-4000-8000-000000000088",
    );
  });

  it("gates: a non-UUID employee id invokes notFound without querying the database", async () => {
    signIn({ role: "admin" });
    await expect(renderPage("not-a-uuid")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(wire.getEmployee).not.toHaveBeenCalled();
  });
});

describe("employee form", () => {
  const STALE_LINK =
    "Tautan lama (user keluar org) — dipertahankan bila tak diubah";

  it("new employee: empty defaults, active status, TK/0, no linked account", () => {
    render(<EmployeeForm members={MEMBERS} action={vi.fn()} />);

    expect(screen.getByText("Karyawan Baru")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tambah" })).toBeInTheDocument();
    expect(document.querySelector('input[name="id"]')).toBeNull();
    expect(field("No. Karyawan").value).toBe("");
    expect(field("Nama").value).toBe("");
    expect(field("Status").value).toBe("active");
    expect(field("Status Pajak (TER)").value).toBe("TK0");
    expect(field("Gaji Pokok (Rp/bulan)").value).toBe("");
    expect(screen.queryByText(/^Rp/)).toBeNull();
    expect(field("Tanggal Masuk").value).toBe("");
    expect(field("Bank").value).toBe("");
    expect(field("No. Rekening").value).toBe("");
    expect(field("No. WhatsApp").value).toBe("");
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(field("Akun User Tertaut").value).toBe("");
    expect(optionLabels("Akun User Tertaut")).toEqual([
      "— Tanpa tautan —",
      "Ani (ani@contoh.co.id)",
      "budi@contoh.co.id (budi@contoh.co.id)",
    ]);
  });

  it("edit employee: prefilled from the record, id sent as a hidden field", () => {
    render(
      <EmployeeForm employee={EMPLOYEE} members={MEMBERS} action={vi.fn()} />,
    );

    expect(screen.getByText("Edit Karyawan")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Simpan" })).toBeInTheDocument();
    expect(document.querySelector('input[name="id"]')).toHaveProperty(
      "value",
      EMPLOYEE.id,
    );
    expect(field("No. Karyawan").value).toBe("EMP-001");
    expect(field("Nama").value).toBe("Budi Santoso");
    expect(field("Status").value).toBe("active");
    expect(field("Status Pajak (TER)").value).toBe("TK1");
    expect(field("Gaji Pokok (Rp/bulan)").value).toBe("5000000");
    expect(screen.getByText("Rp5.000.000")).toBeInTheDocument();
    expect(field("Tanggal Masuk").value).toBe("2024-01-15");
    expect(field("Bank").value).toBe("BCA");
    expect(field("No. Rekening").value).toBe("1234567890");
    expect(field("No. WhatsApp").value).toBe("081234567890");
    expect(screen.getByRole("checkbox")).toBeChecked();
  });

  it("linked account: keeps a link to a user who left as its own option", () => {
    const stillMember = [
      ...MEMBERS,
      { id: LINKED_USER, name: "Budi Santoso", email: "budi.s@contoh.co.id" },
    ];
    render(
      <EmployeeForm
        employee={EMPLOYEE}
        members={stillMember}
        action={vi.fn()}
      />,
    );
    expect(field("Akun User Tertaut").value).toBe(LINKED_USER);
    expect(optionLabels("Akun User Tertaut")).not.toContain(STALE_LINK);

    cleanup();
    render(
      <EmployeeForm employee={EMPLOYEE} members={MEMBERS} action={vi.fn()} />,
    );
    expect(field("Akun User Tertaut").value).toBe(LINKED_USER);
    expect(optionLabels("Akun User Tertaut")).toEqual([
      "— Tanpa tautan —",
      STALE_LINK,
      "Ani (ani@contoh.co.id)",
      "budi@contoh.co.id (budi@contoh.co.id)",
    ]);

    cleanup();
    render(
      <EmployeeForm
        employee={{ ...EMPLOYEE, userId: null }}
        members={MEMBERS}
        action={vi.fn()}
      />,
    );
    expect(field("Akun User Tertaut").value).toBe("");
    expect(optionLabels("Akun User Tertaut")).not.toContain(STALE_LINK);
  });

  it("lists every tax status in official PTKP notation and the three employee statuses", () => {
    render(<EmployeeForm members={MEMBERS} action={vi.fn()} />);

    expect(optionLabels("Status Pajak (TER)")).toEqual([
      "TK/0",
      "TK/1",
      "TK/2",
      "TK/3",
      "K/I/0",
      "K/I/1",
      "K/I/2",
      "K/I/3",
    ]);
    expect(optionLabels("Status")).toEqual(["Aktif", "Resign", "Ditangguhkan"]);
  });

  it("salary keeps digits only and shows the formatted amount", () => {
    render(<EmployeeForm members={MEMBERS} action={vi.fn()} />);

    type("Gaji Pokok (Rp/bulan)", "Rp1.500.000");
    expect(field("Gaji Pokok (Rp/bulan)").value).toBe("1500000");
    expect(screen.getByText("Rp1.500.000")).toBeInTheDocument();

    type("Gaji Pokok (Rp/bulan)", "abc");
    expect(field("Gaji Pokok (Rp/bulan)").value).toBe("0");
    expect(screen.getByText("Rp0")).toBeInTheDocument();

    // Di atas Number.MAX_SAFE_INTEGER: dikosongkan, bukan dikirim.
    type("Gaji Pokok (Rp/bulan)", "9007199254740992");
    expect(field("Gaji Pokok (Rp/bulan)").value).toBe("");
    expect(screen.queryByText(/^Rp/)).toBeNull();
  });

  it("submit sends every field, plus the id and the WhatsApp opt-in only when set", () => {
    // Tidak pernah selesai: tombol harus tetap menampilkan keadaan menyimpan.
    const action = vi.fn<(fd: FormData) => Promise<void>>(
      () => new Promise<void>(() => {}),
    );
    render(<EmployeeForm members={MEMBERS} action={action} />);
    const submitNew = screen.getByRole("button", { name: "Tambah" });
    fireEvent.submit(submitNew.closest("form") as HTMLFormElement);
    const sent = action.mock.calls[0][0];
    expect(sent.has("id")).toBe(false);
    expect(sent.has("waNotifyOptIn")).toBe(false);
    expect(sent.get("employeeNo")).toBe("");
    expect(sent.get("name")).toBe("");
    expect(sent.get("status")).toBe("active");
    expect(sent.get("taxStatus")).toBe("TK0");
    expect(sent.get("baseSalary")).toBe("");
    expect(sent.get("linkedUserId")).toBe("");
    expect(screen.getByRole("button", { name: "Menyimpan…" })).toBeDisabled();

    cleanup();
    render(
      <EmployeeForm employee={EMPLOYEE} members={MEMBERS} action={action} />,
    );
    fireEvent.submit(
      screen
        .getByRole("button", { name: "Simpan" })
        .closest("form") as HTMLFormElement,
    );
    const sentEdit = action.mock.calls[1][0];
    expect(sentEdit.get("id")).toBe(EMPLOYEE.id);
    expect(sentEdit.get("employeeNo")).toBe("EMP-001");
    expect(sentEdit.get("name")).toBe("Budi Santoso");
    expect(sentEdit.get("status")).toBe("active");
    expect(sentEdit.get("taxStatus")).toBe("TK1");
    expect(sentEdit.get("baseSalary")).toBe("5000000");
    expect(sentEdit.get("hireDate")).toBe("2024-01-15");
    expect(sentEdit.get("bankName")).toBe("BCA");
    expect(sentEdit.get("bankAccount")).toBe("1234567890");
    expect(sentEdit.get("phone")).toBe("081234567890");
    expect(sentEdit.get("waNotifyOptIn")).toBe("on");
    expect(sentEdit.get("linkedUserId")).toBe(LINKED_USER);
  });
});

const ROWS: PenaltyRow[] = [
  {
    id: "p1",
    employeeId: "e1",
    employeeName: "Ani",
    employeeNo: "EMP-001",
    severity: "ringan",
    points: 5,
    reason: "Terlambat apel",
    note: "Surat peringatan pertama",
    issuedAt: new Date("2026-11-15T05:00:00Z"),
  },
  {
    id: "p2",
    employeeId: "e2",
    employeeName: "Budi",
    employeeNo: "EMP-002",
    severity: "berat",
    points: 25,
    reason: "Mangkir",
    note: null,
    issuedAt: new Date("2026-11-16T10:30:00Z"),
  },
];
const ALL = { rows: ROWS, totalPoints: 30, scope: "all", truncated: false };

describe("penalti page", () => {
  async function renderPage() {
    return render(await PenaltiPage());
  }

  it("admin: whole-organisation history with the employee column and the form to record a penalty", async () => {
    signIn({ role: "admin" });
    wire.listPenalties.mockResolvedValue(ALL);
    wire.listEmployees.mockResolvedValue([
      { ...EMPLOYEE, id: "e1", employeeNo: "EMP-001", name: "Ani" },
      { ...EMPLOYEE, id: "e2", employeeNo: "EMP-002", name: "Budi" },
    ]);
    await renderPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Poin Penalti" }),
    ).toBeInTheDocument();
    expect(screen.getByText("SDM & Tim")).toBeInTheDocument();
    expect(
      screen.getByText("Catatan pelanggaran kebijakan seluruh karyawan."),
    ).toBeInTheDocument();
    expect(screen.getByText("Total Poin Tercatat")).toBeInTheDocument();
    expect(screen.getByText("30 poin")).toBeInTheDocument();
    expect(screen.getByText("Dari 2 catatan")).toBeInTheDocument();
    expect(statIcon("Total Poin Tercatat")).toHaveClass("bg-status-warning-bg");
    expect(statIcon("Total Poin Tercatat").querySelector("svg")).toHaveClass(
      "lucide-shield-alert",
    );

    expect(screen.getByText("Riwayat Penalti")).toBeInTheDocument();
    expect(headerCells()).toEqual([
      "Tanggal",
      "Karyawan",
      "Tingkat",
      "Poin",
      "Alasan",
    ]);
    const rows = screen.getAllByRole("row").slice(1);
    const [ani, budi] = rows.map((row) => within(row));
    expect(ani.getByText("2026-11-15 12:00 WIB")).toBeInTheDocument();
    expect(ani.getByText("Ani")).toBeInTheDocument();
    expect(ani.getByText("EMP-001")).toBeInTheDocument();
    expect(ani.getByText("Ringan")).toBeInTheDocument();
    expect(ani.getByText("5")).toBeInTheDocument();
    expect(ani.getByText("Terlambat apel")).toBeInTheDocument();
    expect(ani.getByText("Surat peringatan pertama")).toBeInTheDocument();
    expect(budi.getByText("2026-11-16 17:30 WIB")).toBeInTheDocument();
    expect(budi.getByText("Berat")).toBeInTheDocument();
    expect(budi.getByText("25")).toBeInTheDocument();
    expect(budi.queryByText("Surat peringatan pertama")).toBeNull();

    expect(screen.getByText("Catat Penalti Baru")).toBeInTheDocument();
    expect(issueFormOptions()).toEqual(["Ani (EMP-001)", "Budi (EMP-002)"]);
    expect(wire.listEmployees).toHaveBeenCalledWith(ORG, { limit: 500 });
    expect(wire.listPenalties).toHaveBeenCalledWith(SELF, ORG);
  });

  it("member: own history only, no employee column and no form to record a penalty", async () => {
    signIn({ role: "member" });
    wire.listPenalties.mockResolvedValue({
      ...ALL,
      totalPoints: 5,
      scope: "own",
    });
    await renderPage();

    expect(
      screen.getByText(
        "Catatan pelanggaran kebijakan Anda — transparan dan terdokumentasi.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Total Poin Anda")).toBeInTheDocument();
    expect(screen.getByText("5 poin")).toBeInTheDocument();
    expect(screen.getByText("Riwayat Saya")).toBeInTheDocument();
    expect(headerCells()).toEqual(["Tanggal", "Tingkat", "Poin", "Alasan"]);
    expect(screen.getByText("Ringan")).toBeInTheDocument();
    expect(screen.queryByText("Ani")).toBeNull();
    expect(screen.queryByText("Catat Penalti Baru")).toBeNull();
    expect(wire.listEmployees).not.toHaveBeenCalled();
  });

  it("own history with no rows: clean record, success icon", async () => {
    signIn({ role: "member" });
    wire.listPenalties.mockResolvedValue({
      rows: [],
      totalPoints: 0,
      scope: "own",
      truncated: false,
    });
    await renderPage();

    expect(screen.getByText("0 poin")).toBeInTheDocument();
    expect(screen.getByText("Dari 0 catatan")).toBeInTheDocument();
    expect(statIcon("Total Poin Anda")).toHaveClass("bg-status-success-bg");
    expect(statIcon("Total Poin Anda").querySelector("svg")).toHaveClass(
      "lucide-shield-check",
    );
    expect(screen.getByText("Catatan bersih")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Tidak ada pelanggaran kebijakan yang tercatat pada akun Anda.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("whole-organisation history with no rows: nothing recorded yet", async () => {
    signIn({ role: "admin" });
    wire.listPenalties.mockResolvedValue({
      rows: [],
      totalPoints: 0,
      scope: "all",
      truncated: false,
    });
    wire.listEmployees.mockResolvedValue([]);
    await renderPage();

    expect(screen.getByText("Belum ada catatan penalti")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Pelanggaran kebijakan yang dicatat akan tampil pada tabel ini.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Catat Penalti Baru")).toBeInTheDocument();
  });

  it("says so when the list was cut at the limit", async () => {
    signIn({ role: "admin" });
    wire.listPenalties.mockResolvedValue({ ...ALL, truncated: true });
    wire.listEmployees.mockResolvedValue([]);
    await renderPage();

    expect(
      screen.getByText("Dari 2 catatan (ditampilkan 200)"),
    ).toBeInTheDocument();
  });

  it("gates: signed out goes to /login before any lookup", async () => {
    wire.getSession.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT;/login");
    expect(wire.listPenalties).not.toHaveBeenCalled();
  });

  it("gates: a session without an organisation goes to /dashboard", async () => {
    signIn();
    wire.resolveSessionIds.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow("NEXT_REDIRECT;/dashboard");
    expect(wire.listPenalties).not.toHaveBeenCalled();
  });
});

function issueFormOptions() {
  return within(
    screen.getByRole("list", { name: "Opsi karyawan form penalti" }),
  )
    .getAllByRole("listitem")
    .map((li) => li.textContent);
}
