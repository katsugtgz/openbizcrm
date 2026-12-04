import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { toast } from "sonner";

/**
 * Dialog sweep: closing a dialog must not leave part of a draft behind.
 * Fields the dialog does not control are removed together with the dialog
 * content, but a select value kept in React state outlives the close, so the
 * next opening would show the old choice next to empty fields.
 * Server actions touch the database, so they are replaced by spies.
 */
type Reply = { ok: boolean };
const wire = vi.hoisted(() => ({
  createContactAction: vi.fn<(fd: FormData) => Promise<Reply>>(async () => ({
    ok: true,
  })),
  createTaskAction: vi.fn<(fd: FormData) => Promise<Reply>>(async () => ({
    ok: true,
  })),
  createProjectAction: vi.fn<(fd: FormData) => Promise<Reply>>(async () => ({
    ok: true,
  })),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/app/(app)/crm/actions", () => ({
  createCompanyAction: vi.fn(),
  createContactAction: wire.createContactAction,
  deleteCompanyAction: vi.fn(),
  deleteContactAction: vi.fn(),
  updateCompanyAction: vi.fn(),
  updateContactAction: vi.fn(),
}));
vi.mock("@/app/(app)/proyek/actions", () => ({
  createProjectAction: wire.createProjectAction,
  createTaskAction: wire.createTaskAction,
  createTemplateAction: vi.fn(),
  deleteProjectAction: vi.fn(),
  deleteTemplateAction: vi.fn(),
  generateTodayAction: vi.fn(),
  updateProjectStatusAction: vi.fn(),
}));

import { NewContactDialog } from "@/app/(app)/crm/perusahaan/dialogs";
import { NewProjectDialog } from "@/app/(app)/proyek/project-dialogs";
import { NewTaskDialog } from "@/app/(app)/proyek/[projectId]/task-dialogs";

const COMPANY = { id: "c1", name: "PT Contoh" };

// jsdom has no layout, and Radix Select calls this when it moves focus.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

// Each test starts with empty call histories, so no test depends on the ones before it.
beforeEach(() => {
  vi.clearAllMocks();
});

const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement;
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const waitUntilClosed = (labelInside: string) =>
  waitFor(() => expect(screen.queryByLabelText(labelInside)).toBeNull());
const closeWithEscape = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

/** Radix Select in jsdom: open it from the keyboard, then click the option. */
async function choose(trigger: HTMLElement, option: string) {
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

describe("closing a dialog must not keep the chosen select value", () => {
  it.each(["Batal", "Escape"])(
    "new contact: %s forgets the chosen company",
    async (how) => {
      render(<NewContactDialog companies={[COMPANY]} />);
      click("Kontak Baru");
      type("Perusahaan kontak", "c1");
      type("Nama", "Budi Santoso");
      if (how === "Batal") click("Batal");
      else closeWithEscape();
      await waitUntilClosed("Nama");

      click("Kontak Baru");
      expect(await screen.findByLabelText("Nama")).toHaveValue("");
      expect(field("Perusahaan kontak")).toHaveValue("");
    },
  );

  it.each(["Batal", "Escape"])(
    "new task: %s puts the priority back to the default",
    async (how) => {
      render(<NewTaskDialog projectId="p1" />);
      click("Task Baru");
      await choose(
        screen.getByRole("combobox", { name: "Prioritas" }),
        "Tinggi",
      );
      type("Judul", "Setup server produksi");
      if (how === "Batal") click("Batal");
      else closeWithEscape();
      await waitUntilClosed("Judul");

      click("Task Baru");
      expect(
        await screen.findByRole("combobox", { name: "Prioritas" }),
      ).toHaveTextContent("Sedang");
      expect(field("Judul")).toHaveValue("");
    },
  );

  it.each(["Batal", "Escape"])(
    "new project: %s forgets the client company",
    async (how) => {
      render(<NewProjectDialog companies={[COMPANY]} />);
      click("Proyek Baru");
      await choose(
        screen.getByRole("combobox", { name: "Perusahaan Klien" }),
        "PT Contoh",
      );
      type("Nama", "Implementasi ERP");
      if (how === "Batal") click("Batal");
      else closeWithEscape();
      await waitUntilClosed("Nama");

      click("Proyek Baru");
      expect(
        await screen.findByRole("combobox", { name: "Perusahaan Klien" }),
      ).toHaveTextContent("Opsional");
      expect(field("Nama")).toHaveValue("");
    },
  );
});

describe("a saved draft must not leave its select value behind either", () => {
  it("new contact: the next contact starts without a company", async () => {
    render(<NewContactDialog companies={[COMPANY]} />);
    click("Kontak Baru");
    type("Perusahaan kontak", "c1");
    type("Nama", "Budi Santoso");
    click("Simpan");
    await waitUntilClosed("Nama");
    expect(wire.createContactAction.mock.calls[0][0].get("companyId")).toBe(
      "c1",
    );
    expect(toast.success).toHaveBeenCalledWith("Kontak ditambahkan.");

    click("Kontak Baru");
    await screen.findByLabelText("Nama");
    expect(field("Perusahaan kontak")).toHaveValue("");
  });

  it("new task: the next task starts with the default priority", async () => {
    render(<NewTaskDialog projectId="p1" />);
    click("Task Baru");
    await choose(screen.getByRole("combobox", { name: "Prioritas" }), "Tinggi");
    type("Judul", "Setup server produksi");
    click("Simpan");
    await waitUntilClosed("Judul");
    expect(wire.createTaskAction.mock.calls[0][0].get("priority")).toBe("high");
    expect(toast.success).toHaveBeenCalledWith("Task dibuat.");

    click("Task Baru");
    expect(
      await screen.findByRole("combobox", { name: "Prioritas" }),
    ).toHaveTextContent("Sedang");
  });

  it("new project: the next project starts without a client", async () => {
    render(<NewProjectDialog companies={[COMPANY]} />);
    click("Proyek Baru");
    await choose(
      screen.getByRole("combobox", { name: "Perusahaan Klien" }),
      "PT Contoh",
    );
    type("Nama", "Implementasi ERP");
    click("Simpan");
    await waitUntilClosed("Nama");
    expect(
      wire.createProjectAction.mock.calls[0][0].get("clientCompanyId"),
    ).toBe("c1");
    expect(toast.success).toHaveBeenCalledWith("Proyek dibuat.");

    click("Proyek Baru");
    expect(
      await screen.findByRole("combobox", { name: "Perusahaan Klien" }),
    ).toHaveTextContent("Opsional");
  });
});

describe("a close while the save is still running keeps the draft", () => {
  it("new contact: the chosen company survives", async () => {
    let finish: ((reply: Reply) => void) | undefined;
    wire.createContactAction.mockImplementationOnce(
      () => new Promise<Reply>((resolve) => (finish = resolve)),
    );
    try {
      render(<NewContactDialog companies={[COMPANY]} />);
      click("Kontak Baru");
      type("Perusahaan kontak", "c1");
      type("Nama", "Budi Santoso");
      click("Simpan");
      await waitFor(() =>
        expect(wire.createContactAction).toHaveBeenCalledTimes(1),
      );
      click("Batal");
      await waitUntilClosed("Nama");

      click("Kontak Baru");
      await screen.findByLabelText("Nama");
      expect(field("Perusahaan kontak")).toHaveValue("c1");
    } finally {
      // Never leave the save hanging, also when an assertion fails.
      finish?.({ ok: false });
    }
    // The save failed: the user is told and can try again.
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Simpan" })).toBeEnabled(),
    );
  });

  it("new task: a failed save keeps the typed title and due date", async () => {
    wire.createTaskAction.mockImplementationOnce(async () => ({ ok: false }));
    render(<NewTaskDialog projectId="p1" />);
    click("Task Baru");
    type("Judul", "Setup server produksi");
    type("Tenggat", "2026-12-01");
    click("Simpan");
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Simpan" })).toBeEnabled(),
    );

    expect(field("Judul")).toHaveValue("Setup server produksi");
    expect(field("Tenggat")).toHaveValue("2026-12-01");
  });
});
