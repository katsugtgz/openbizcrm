import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  beforeAll,
  afterEach,
} from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";

/**
 * Regression checks for bugs found while fixing the first React Doctor findings.
 * Seams under test are the dialogs' public behaviour only: what the user types
 * and sees, what closes or clears on cancel, and what reaches the server action.
 * Server actions touch the database, so they are replaced by spies.
 */
type Wire = FormData;
type Reply = { ok: boolean };
const wire = vi.hoisted(() => ({
  createInvoiceAction: vi.fn<(fd: Wire) => Promise<Reply>>(async () => ({
    ok: true,
  })),
  createJournalEntryAction: vi.fn<(fd: Wire) => Promise<Reply>>(async () => ({
    ok: true,
  })),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/app/(app)/faktur/actions", () => ({
  recordPaymentAction: vi.fn(),
  createInvoiceAction: wire.createInvoiceAction,
}));
vi.mock("@/app/(app)/akuntansi/actions", () => ({
  addAssetAction: vi.fn(),
  disposeAssetAction: vi.fn(),
  createJournalEntryAction: wire.createJournalEntryAction,
  runDepreciationAction: vi.fn(),
}));
vi.mock("@/app/(app)/cloud/actions", () => ({
  confirmUploadAction: vi.fn(),
  createFolderAction: vi.fn(),
  deleteFileAction: vi.fn(),
  presignUploadAction: vi.fn(),
}));
vi.mock("@/app/(app)/penggajian/actions", () => ({
  previewPayrollAction: vi.fn(),
  runPayrollAction: vi.fn(),
}));
vi.mock("@/app/(app)/pos/actions", () => ({
  checkoutAction: vi.fn(),
}));
vi.mock("@/app/(app)/crm/actions", () => ({
  createDealAction: vi.fn(),
  listCompanyContactsAction: vi.fn(async () => []),
}));

import { PaymentDialog } from "@/app/(app)/faktur/payment-dialog";
import { NewInvoiceDialog } from "@/app/(app)/faktur/new-invoice-dialog";
import { NewEntryDialog } from "@/app/(app)/akuntansi/new-entry-dialog";
import { AddAssetDialog } from "@/app/(app)/akuntansi/aset/add-asset-dialog";
import { DisposeAssetButton } from "@/app/(app)/akuntansi/aset/dispose-asset-button";
import { RunDepreciationDialog } from "@/app/(app)/akuntansi/aset/run-depreciation-dialog";
import { RunPayrollDialog } from "@/app/(app)/penggajian/run-dialog";
import {
  previewPayrollAction,
  runPayrollAction,
} from "@/app/(app)/penggajian/actions";
import { NewDealDialog } from "@/app/(app)/crm/new-deal-dialog";
import { createDealAction } from "@/app/(app)/crm/actions";
import { ProductGrid } from "@/app/(app)/pos/product-grid";
import { CloudBrowser } from "@/app/(app)/cloud/cloud-browser";

const COMPANY = { id: "c1", name: "PT Contoh" };
const ACCOUNTS = [
  { id: "acc-1", code: "111", name: "Kas" },
  { id: "acc-2", code: "500", name: "Beban" },
];
const ASSET_ACCOUNTS = [
  { id: "asset-1", code: "1200", name: "Peralatan" },
  { id: "expense-1", code: "5100", name: "Beban penyusutan" },
];

// 2026-11-28T17:00:00Z is 2026-11-29 00:00 in Jakarta: just past midnight there,
// still the 28th in UTC. The server values below are deliberately a day (or a
// month) older, like a page that stayed open overnight.
const JUST_PAST_MIDNIGHT_WIB = new Date("2026-11-28T17:00:00Z");
const TODAY_WIB = "2026-11-29";
const STALE_DAY = "2026-11-28";
// Mid-month, so every timezone agrees on month and year.
const MID_NOVEMBER_UTC = new Date("2026-11-15T12:00:00Z");
const PREVIEW_OK = {
  ok: true as const,
  preview: {
    employeeCount: 2,
    totalBruto: 10_000_000,
    totalNet: 9_000_000,
    month: 11,
    year: 2026,
  },
};

const field = (label: string | RegExp) =>
  screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement;
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const waitUntilClosed = (labelInside: string | RegExp) =>
  waitFor(() => expect(screen.queryByLabelText(labelInside)).toBeNull());
const closeWithEscape = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

/**
 * jsdom refuses to navigate. A stand-in for window.location records the address
 * the page was about to open instead.
 */
function captureNavigation() {
  const visited: string[] = [];
  const original = Object.getOwnPropertyDescriptor(window, "location");
  Object.defineProperty(window, "location", {
    configurable: true,
    value: Object.defineProperty({}, "href", {
      get: () => "",
      set: (url: string) => visited.push(url),
    }),
  });
  return {
    visited,
    restore: () => {
      if (original) Object.defineProperty(window, "location", original);
    },
  };
}

// jsdom has no layout, and Radix Select calls this when it moves focus.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

/** Radix Select in jsdom: open it from the keyboard, then click the option. */
async function choose(trigger: HTMLElement, option: string) {
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

// Each test starts with empty call histories, so no test depends on the ones before it.
beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("typing an invalid amount must not take the page down", () => {
  it.each(["", "1.000", "abc"])(
    "invoice: price %j after a description is rejected, not crashed",
    (price) => {
      render(<NewInvoiceDialog companies={[COMPANY]} today={TODAY_WIB} />);
      click("Faktur Baru");
      type("Perusahaan faktur", "c1");
      type("Deskripsi item 1", "Jasa konsultansi");
      if (price) type("Harga item 1", price);

      click("Simpan Draf");

      expect(toast.error).toHaveBeenCalledWith(
        "Lengkapi minimal 1 item (deskripsi, qty, harga).",
      );
      expect(wire.createInvoiceAction).not.toHaveBeenCalled();
    },
  );

  it("invoice: an emptied qty is an incomplete item, not a total that is too large", () => {
    // Qty kosong lolos validasi asli form (tidak ada `required`).
    render(<NewInvoiceDialog companies={[COMPANY]} today={TODAY_WIB} />);
    click("Faktur Baru");
    type("Perusahaan faktur", "c1");
    type("Deskripsi item 1", "Jasa konsultansi");
    type("Harga item 1", "1000");
    fireEvent.change(field("Qty item 1"), { target: { value: "" } });

    click("Simpan Draf");

    expect(toast.error).toHaveBeenCalledWith(
      "Lengkapi minimal 1 item (deskripsi, qty, harga).",
    );
    expect(toast.error).not.toHaveBeenCalledWith(
      "Total faktur melebihi batas aman. Kurangi jumlah atau harga item.",
    );
    expect(wire.createInvoiceAction).not.toHaveBeenCalled();
  });

  it("invoice: a qty with a leading zero is a filled item, as on the server", async () => {
    // Server membaca "01" sebagai 1 (actions.ts: digit, lalu Number).
    render(<NewInvoiceDialog companies={[COMPANY]} today={TODAY_WIB} />);
    click("Faktur Baru");
    type("Perusahaan faktur", "c1");
    type("Deskripsi item 1", "Kopi");
    type("Qty item 1", "01");
    type("Harga item 1", "2000");

    // Subtotal dan Total sama-sama terhitung dari item itu.
    expect(
      within(screen.getByRole("status")).getAllByText("Rp2.000"),
    ).toHaveLength(2);
    click("Simpan Draf");

    await waitFor(() =>
      expect(wire.createInvoiceAction).toHaveBeenCalledTimes(1),
    );
    const sent = wire.createInvoiceAction.mock.calls[0][0] as FormData;
    expect(JSON.parse(String(sent.get("items")))).toEqual([
      { description: "Kopi", qty: "01", unitPrice: "2000" },
    ]);
  });

  it.each([
    [["5000000000000000", "5000000000000000"], "0", 2],
    [["9007199254740991"], "11", 1],
  ])(
    "invoice: totals beyond the safe limit (%j, PPN %s) show a dash, not a crash",
    (prices, tax, dashes) => {
      render(<NewInvoiceDialog companies={[COMPANY]} today={TODAY_WIB} />);
      click("Faktur Baru");
      type("Perusahaan faktur", "c1");
      prices.forEach((price, i) => {
        if (i > 0) click("+ Item");
        type(`Harga item ${i + 1}`, price);
        type(`Deskripsi item ${i + 1}`, "Barang");
      });
      type("PPN (%)", tax);

      const status = screen.getByRole("status");
      expect(within(status).getAllByText("—")).toHaveLength(dashes);
      click("Simpan Draf");
      // Itemnya lengkap; yang salah totalnya. Pesan "lengkapi item" menyesatkan.
      expect(toast.error).toHaveBeenCalledWith(
        "Total faktur melebihi batas aman. Kurangi jumlah atau harga item.",
      );
      expect(wire.createInvoiceAction).not.toHaveBeenCalled();
    },
  );

  it.each(["", "0", "-1", "1.5"])(
    "invoice: qty %j at a valid price is an incomplete item, not an oversized total",
    (qty) => {
      render(<NewInvoiceDialog companies={[COMPANY]} today={TODAY_WIB} />);
      click("Faktur Baru");
      type("Perusahaan faktur", "c1");
      type("Deskripsi item 1", "Jasa konsultansi");
      type("Harga item 1", "1000");
      type("Qty item 1", qty);

      // Browsers stop a zero or fractional qty before submit; send the form
      // directly so the handler is reached for every value.
      fireEvent.submit(field("Deskripsi item 1").form!);

      // Nothing is added up for this item, so its total cannot be too large.
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Lengkapi minimal 1 item (deskripsi, qty, harga).",
      );
      expect(wire.createInvoiceAction).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["1", "9007199254740992"],
    ["2", "5000000000000001"],
  ])(
    "invoice: qty %s at price %s is an oversized total, not an incomplete item",
    (qty, price) => {
      render(<NewInvoiceDialog companies={[COMPANY]} today={TODAY_WIB} />);
      click("Faktur Baru");
      type("Perusahaan faktur", "c1");
      type("Deskripsi item 1", "Jasa");
      type("Qty item 1", qty);
      type("Harga item 1", price);

      click("Simpan Draft");

      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Total faktur melebihi batas aman. Kurangi jumlah atau harga item.",
      );
      expect(wire.createInvoiceAction).not.toHaveBeenCalled();
    },
  );

  it.each(["1.000.", "10.5", "abc"])(
    "journal: debit %j is reported and the draft stays unsavable",
    (bad) => {
      render(<NewEntryDialog accounts={ACCOUNTS} defaultDate={TODAY_WIB} />);
      click("Entri Baru");
      // Accounts chosen first, so the status line reports the amount, not the account.
      type("Akun baris 1", "acc-1");
      type("Akun baris 2", "acc-2");
      type("Debit baris 1", bad);

      const status = screen.getByRole("status");
      expect(status).toHaveTextContent(/harus bilangan bulat/);
      expect(within(status).getAllByText("Rp0")).toHaveLength(2);
      expect(
        screen.getByRole("button", { name: "Simpan Draf" }),
      ).toBeDisabled();
    },
  );

  it("journal: a total beyond the safe limit shows a dash instead of crashing", () => {
    render(<NewEntryDialog accounts={ACCOUNTS} defaultDate={TODAY_WIB} />);
    click("Entri Baru");
    type("Debit baris 1", "9007199254740991");
    type("Debit baris 2", "9007199254740991");

    const status = screen.getByRole("status");
    expect(within(status).getAllByText("—")).toHaveLength(1);
  });
});

describe("closing a dialog must not keep part of what was typed", () => {
  it("invoice: Batal clears the draft", async () => {
    render(<NewInvoiceDialog companies={[COMPANY]} today={TODAY_WIB} />);
    click("Faktur Baru");
    type("Perusahaan faktur", "c1");
    type("Harga item 1", "1000");
    type("Deskripsi item 1", "Foo");
    click("+ Item");
    click("Batal");
    await waitUntilClosed("Deskripsi item 1");

    click("Faktur Baru");
    expect(await screen.findAllByLabelText(/^Deskripsi item/)).toHaveLength(1);
    expect(field("Deskripsi item 1")).toHaveValue("");
    expect(field("Perusahaan faktur")).toHaveValue("");
  });

  it("invoice: the draft survives a close while the save is still running", async () => {
    let finish: ((reply: Reply) => void) | undefined;
    wire.createInvoiceAction.mockImplementationOnce(
      () => new Promise<Reply>((resolve) => (finish = resolve)),
    );
    try {
      render(<NewInvoiceDialog companies={[COMPANY]} today={TODAY_WIB} />);
      click("Faktur Baru");
      type("Perusahaan faktur", "c1");
      type("Harga item 1", "1000");
      type("Deskripsi item 1", "Foo");
      click("Simpan Draf");
      await waitFor(() =>
        expect(wire.createInvoiceAction).toHaveBeenCalledTimes(1),
      );
      click("Batal");
      await waitUntilClosed("Deskripsi item 1");

      click("Faktur Baru");
      expect(await screen.findByLabelText("Deskripsi item 1")).toHaveValue(
        "Foo",
      );
    } finally {
      // Never leave the save hanging, also when an assertion fails: a pending
      // transition leaks into later tests.
      finish?.({ ok: false });
    }
    // The save failed: the user is told and can try again.
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Simpan Draf" })).toBeEnabled(),
    );
  });

  it("new deal: Batal clears the typed title", async () => {
    render(<NewDealDialog companies={[COMPANY]} />);
    click("Deal Baru");
    type("Judul", "Proyek ERP ABC");
    click("Batal");
    await waitUntilClosed("Judul");

    click("Deal Baru");
    expect(await screen.findByLabelText("Judul")).toHaveValue("");
  });

  it("new deal: the draft survives Batal while the save is still running", async () => {
    let finish: ((reply: Reply) => void) | undefined;
    vi.mocked(createDealAction).mockImplementationOnce(
      () => new Promise<Reply>((resolve) => (finish = resolve)),
    );
    try {
      render(<NewDealDialog companies={[COMPANY]} />);
      click("Deal Baru");
      await choose(
        screen.getByRole("combobox", { name: "Perusahaan" }),
        COMPANY.name,
      );
      type("Judul", "Proyek ERP ABC");
      click("Simpan");
      await waitFor(() => expect(createDealAction).toHaveBeenCalledTimes(1));
      click("Batal");
      await waitUntilClosed("Judul");

      click("Deal Baru");
      expect(await screen.findByLabelText("Judul")).toHaveValue(
        "Proyek ERP ABC",
      );
    } finally {
      // Never leave the save hanging, also when an assertion fails.
      finish?.({ ok: false });
    }
  });

  it.each(["Batal", "Escape"])("journal: %s clears the rows", async (how) => {
    render(<NewEntryDialog accounts={ACCOUNTS} defaultDate={TODAY_WIB} />);
    click("Entri Baru");
    click("+ Baris");
    type("Debit baris 2", "1000");
    if (how === "Batal") click("Batal");
    else closeWithEscape();
    await waitUntilClosed("Debit baris 1");

    click("Entri Baru");
    const debits = await screen.findAllByLabelText(/^Debit baris/);
    expect(debits).toHaveLength(2);
    for (const debit of debits) expect(debit).toHaveValue("");
  });

  it("new asset: Batal forgets the chosen depreciation accounts", async () => {
    render(
      <AddAssetDialog
        expenseAccounts={[ASSET_ACCOUNTS[1]]}
        assetAccounts={[ASSET_ACCOUNTS[0]]}
        isAdmin
        today={TODAY_WIB}
      />,
    );
    click("Aset Baru");
    type("Akun beban penyusutan", "expense-1");
    type("Akun akumulasi penyusutan", "asset-1");
    click("Batal");
    await waitUntilClosed("Akun beban penyusutan");

    click("Aset Baru");
    expect(await screen.findByLabelText("Akun beban penyusutan")).toHaveValue(
      "",
    );
    expect(field("Akun akumulasi penyusutan")).toHaveValue("");
  });

  it("payment: the amount starts from the remaining balance every time", async () => {
    const { rerender } = render(
      <PaymentDialog
        invoiceId="inv-1"
        remaining={1_000_000}
        today={TODAY_WIB}
      />,
    );
    click("Catat Pembayaran");
    type("Jumlah (Rp)", "50000");
    click("Batal");
    await waitUntilClosed("Jumlah (Rp)");
    // Another payment was recorded meanwhile: the balance is no longer the same.
    rerender(
      <PaymentDialog invoiceId="inv-1" remaining={950_000} today={TODAY_WIB} />,
    );

    click("Catat Pembayaran");
    expect(await screen.findByLabelText("Jumlah (Rp)")).toHaveValue("950000");
  });

  it("journal: rows survive a close while the save is still running", async () => {
    let finish: ((reply: Reply) => void) | undefined;
    wire.createJournalEntryAction.mockImplementationOnce(
      () => new Promise<Reply>((resolve) => (finish = resolve)),
    );
    try {
      render(<NewEntryDialog accounts={ACCOUNTS} defaultDate={TODAY_WIB} />);
      click("Entri Baru");
      type("Akun baris 1", "acc-1");
      type("Akun baris 2", "acc-2");
      type("Debit baris 1", "1000");
      type("Kredit baris 2", "1000");
      click("Simpan Draf");
      await waitFor(() =>
        expect(wire.createJournalEntryAction).toHaveBeenCalledTimes(1),
      );
      click("Batal");
      await waitUntilClosed("Debit baris 1");

      click("Entri Baru");
      expect(await screen.findByLabelText("Debit baris 1")).toHaveValue("1000");
    } finally {
      // Never leave the save hanging, also when an assertion fails.
      finish?.({ ok: false });
    }
    // The save failed: the user is told and can try again.
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Simpan Draf" })).toBeEnabled(),
    );
  });
});

describe("a failed save must not hide its error", () => {
  it("payroll: a failed run keeps the dialog open and shows the message", async () => {
    vi.mocked(previewPayrollAction).mockResolvedValueOnce({
      ok: true,
      preview: {
        employeeCount: 2,
        totalBruto: 10_000_000,
        totalNet: 9_000_000,
        month: 11,
        year: 2026,
      },
    });
    vi.mocked(runPayrollAction).mockResolvedValueOnce({
      ok: false,
      error: "Gagal menjalankan payroll.",
    });
    render(<RunPayrollDialog now={MID_NOVEMBER_UTC.getTime()} />);
    click("Jalankan Payroll");
    click("Tinjau");
    await waitFor(() => expect(previewPayrollAction).toHaveBeenCalledTimes(1));
    fireEvent.click(
      await screen.findByRole("button", { name: "Konfirmasi Jalankan" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Gagal menjalankan payroll.",
    );
    expect(field("Bulan")).toBeVisible();
  });

  it("payroll: a failed run is reported even when the dialog was closed meanwhile", async () => {
    vi.mocked(previewPayrollAction).mockResolvedValueOnce({
      ok: true,
      preview: {
        employeeCount: 2,
        totalBruto: 10_000_000,
        totalNet: 9_000_000,
        month: 11,
        year: 2026,
      },
    });
    let finish: (() => void) | undefined;
    vi.mocked(runPayrollAction).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ ok: false, error: "Gagal menjalankan payroll." });
        }),
    );
    try {
      render(<RunPayrollDialog now={MID_NOVEMBER_UTC.getTime()} />);
      click("Jalankan Payroll");
      click("Tinjau");
      await waitFor(() =>
        expect(previewPayrollAction).toHaveBeenCalledTimes(1),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Konfirmasi Jalankan" }),
      );
      await waitFor(() => expect(runPayrollAction).toHaveBeenCalledTimes(1));
      // The user closes the dialog while the run is still going, then opens
      // it again before the run has answered.
      closeWithEscape();
      await waitUntilClosed("Bulan");
      click("Jalankan Payroll");
      await screen.findByLabelText("Bulan");
    } finally {
      // Never leave the run hanging, also when an assertion fails.
      finish?.();
    }

    // The message inside the dialog was gone with the dismissed session, so a
    // toast must say it.
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Gagal menjalankan payroll."),
    );

    // The run failed after the reopen. Its error belongs to the dismissed
    // session, so it must not sit under the form that is open now. Opening
    // the dialog clears the error anyway: checking only after another reopen
    // would pass without the session guard.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Tinjau" })).toBeEnabled(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Konfirmasi Jalankan" }),
    ).toBeNull();
  });

  it("payroll: a preview that arrives after the dialog was reopened is dropped", async () => {
    let finish: ((reply: typeof PREVIEW_OK) => void) | undefined;
    vi.mocked(previewPayrollAction).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    try {
      render(<RunPayrollDialog now={MID_NOVEMBER_UTC.getTime()} />);
      click("Jalankan Payroll");
      click("Tinjau");
      await waitFor(() =>
        expect(previewPayrollAction).toHaveBeenCalledTimes(1),
      );
      closeWithEscape();
      await waitUntilClosed("Bulan");
      click("Jalankan Payroll");
      await screen.findByLabelText("Bulan");
    } finally {
      // Never leave the preview hanging, also when an assertion fails.
      finish?.(PREVIEW_OK);
    }
    await screen.findByRole("button", { name: "Tinjau" });

    // The form is back to its defaults, so totals for the dismissed attempt must
    // not sit under it: Konfirmasi would run that other period.
    expect(
      screen.queryByRole("button", { name: "Konfirmasi Jalankan" }),
    ).toBeNull();
    expect(screen.queryByText(/Karyawan aktif/)).toBeNull();
  });

  it("payroll: a successful run closes the dialog, so Konfirmasi cannot be pressed again", async () => {
    vi.mocked(previewPayrollAction).mockResolvedValueOnce(PREVIEW_OK);
    vi.mocked(runPayrollAction).mockResolvedValueOnce({
      ok: true,
      redirectTo: "/penggajian?ok=selesai",
    });
    const navigation = captureNavigation();
    try {
      render(<RunPayrollDialog now={MID_NOVEMBER_UTC.getTime()} />);
      click("Jalankan Payroll");
      click("Tinjau");
      fireEvent.click(
        await screen.findByRole("button", { name: "Konfirmasi Jalankan" }),
      );

      await waitUntilClosed("Bulan");
      expect(
        screen.queryByRole("button", { name: "Konfirmasi Jalankan" }),
      ).toBeNull();
      expect(navigation.visited).toEqual(["/penggajian?ok=selesai"]);
    } finally {
      navigation.restore();
    }
  });

  it("payroll: a run that succeeds after the dialog was reopened navigates without closing the new session", async () => {
    vi.mocked(previewPayrollAction).mockResolvedValueOnce(PREVIEW_OK);
    let finish: (() => void) | undefined;
    vi.mocked(runPayrollAction).mockImplementationOnce(
      () =>
        new Promise<{ ok: true; redirectTo: string }>((resolve) => {
          finish = () =>
            resolve({ ok: true, redirectTo: "/penggajian?ok=selesai" });
        }),
    );
    const navigation = captureNavigation();
    try {
      render(<RunPayrollDialog now={MID_NOVEMBER_UTC.getTime()} />);
      click("Jalankan Payroll");
      click("Tinjau");
      fireEvent.click(
        await screen.findByRole("button", { name: "Konfirmasi Jalankan" }),
      );
      await waitFor(() => expect(runPayrollAction).toHaveBeenCalledTimes(1));
      // The user closes the dialog while the run is still going, then opens
      // it again: a session that did not start the run.
      closeWithEscape();
      await waitUntilClosed("Bulan");
      click("Jalankan Payroll");
      await screen.findByLabelText("Bulan");

      finish?.();
      await waitFor(() =>
        expect(navigation.visited).toEqual(["/penggajian?ok=selesai"]),
      );
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Tinjau" })).toBeEnabled(),
      );
      // The page moves on to the result, but the dialog that is open now is
      // not the one that ran, so the old answer leaves it alone.
      expect(screen.getByLabelText("Bulan")).toBeVisible();
      expect(
        screen.queryByRole("button", { name: "Konfirmasi Jalankan" }),
      ).toBeNull();
    } finally {
      // Never leave the run hanging, also when an assertion fails.
      finish?.();
      navigation.restore();
    }
  });
});

describe("the payroll dialog shows the period that will be run", () => {
  it("payroll: Tinjau keeps the chosen month and year on screen", async () => {
    vi.mocked(previewPayrollAction).mockResolvedValueOnce({
      ok: true,
      preview: {
        employeeCount: 2,
        totalBruto: 10_000_000,
        totalNet: 9_000_000,
        month: 9,
        year: 2025,
      },
    });
    render(<RunPayrollDialog now={MID_NOVEMBER_UTC.getTime()} />);
    click("Jalankan Payroll");
    type("Bulan", "9");
    type("Tahun", "2025");
    click("Tinjau");

    // The totals and the confirmation are for September 2025, so the form must
    // still say September 2025 next to them.
    await screen.findByRole("button", { name: "Konfirmasi Jalankan" });
    expect(field("Bulan")).toHaveValue("9");
    expect(field("Tahun")).toHaveValue(2025);
  });
});

describe("rows keep their values and the server gets the same data as before", () => {
  it("invoice: removing the last item keeps earlier rows and sends only the wire fields", async () => {
    render(<NewInvoiceDialog companies={[COMPANY]} today={TODAY_WIB} />);
    click("Faktur Baru");
    await screen.findByLabelText("Deskripsi item 1");
    click("+ Item");
    click("+ Item");
    for (const n of [1, 2, 3]) {
      type(`Harga item ${n}`, "1000");
      type(`Qty item ${n}`, "2");
    }
    ["A", "B", "C"].forEach((v, i) => type(`Deskripsi item ${i + 1}`, v));

    click("− Item terakhir");

    const left = screen.getAllByLabelText(/^Deskripsi item/);
    expect(left.map((el) => (el as HTMLInputElement).value)).toEqual([
      "A",
      "B",
    ]);
    type("Perusahaan faktur", "c1");
    click("Simpan Draf");
    await waitFor(() =>
      expect(wire.createInvoiceAction).toHaveBeenCalledTimes(1),
    );
    const sent = wire.createInvoiceAction.mock.calls[0][0];
    expect(String(sent.get("items"))).toBe(
      '[{"description":"A","qty":"2","unitPrice":"1000"},{"description":"B","qty":"2","unitPrice":"1000"}]',
    );
  });

  it("journal: + Baris appends a row and the lines keep their old payload bytes", async () => {
    render(<NewEntryDialog accounts={ACCOUNTS} defaultDate={TODAY_WIB} />);
    click("Entri Baru");
    const selects = await screen.findAllByLabelText(/^Akun baris/);
    expect(selects).toHaveLength(2);
    fireEvent.change(selects[0], { target: { value: "acc-1" } });
    fireEvent.change(selects[1], { target: { value: "acc-2" } });
    type("Debit baris 1", "1000");
    type("Kredit baris 2", "400");

    click("+ Baris");
    // The new row comes last and empty; the rows filled before keep their values.
    const after = await screen.findAllByLabelText(/^Debit baris/);
    expect(after.map((el) => (el as HTMLInputElement).value)).toEqual([
      "1000",
      "",
      "",
    ]);
    type("Akun baris 3", "acc-2");
    type("Kredit baris 3", "600");

    click("Simpan Draf");
    await waitFor(() =>
      expect(wire.createJournalEntryAction).toHaveBeenCalledTimes(1),
    );

    const sent = wire.createJournalEntryAction.mock.calls[0][0];
    expect(String(sent.get("lines"))).toBe(
      '[{"accountId":"acc-1","debit":"1000","credit":""},{"accountId":"acc-2","debit":"","credit":"400"},{"accountId":"acc-2","debit":"","credit":"600"}]',
    );
  });
});

describe("the dialog close button must not scroll away with a long form", () => {
  it("stays pinned at the top of the scrolling body, which holds everything else", () => {
    render(<RunPayrollDialog now={MID_NOVEMBER_UTC.getTime()} />);
    click("Jalankan Payroll");

    const content = document.querySelector(
      '[data-slot="dialog-content"]',
    ) as HTMLElement;
    const body = content.querySelector(
      '[data-slot="dialog-body"]',
    ) as HTMLElement;
    expect(body).toContainElement(screen.getByLabelText("Bulan"));
    expect(body).toContainElement(
      screen.getByRole("button", { name: "Batal" }),
    );
    expect(body).toHaveClass("overflow-y-auto");
    const close = within(content).getByRole("button", { name: "Tutup" });
    // Menempel (sticky) di dalam area gulir: tidak ikut menggulir, dan tetap
    // pemberhentian Tab terakhir.
    const anchor = close.closest('[data-slot="dialog-close-anchor"]');
    expect(anchor).toHaveClass("sticky");
    expect(body.lastElementChild).toBe(anchor);
  });
});

describe("default dates come from the moment the dialog is opened", () => {
  it.each([
    ["payment", "Catat Pembayaran", "Tanggal bayar (WIB)"],
    ["new asset", "Aset Baru", "Tanggal perolehan (WIB)"],
  ])("%s dialog", async (_name, trigger, label) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(JUST_PAST_MIDNIGHT_WIB);
    render(
      <>
        <PaymentDialog invoiceId="inv-1" remaining={5000} today={STALE_DAY} />
        <AddAssetDialog
          expenseAccounts={[]}
          assetAccounts={[]}
          isAdmin
          today={STALE_DAY}
        />
      </>,
    );

    click(trigger);
    expect(await screen.findByLabelText(label)).toHaveValue(TODAY_WIB);
  });

  it("disposal dialog", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(JUST_PAST_MIDNIGHT_WIB);
    render(
      <DisposeAssetButton
        assetId="a1"
        assetAccounts={[]}
        expenseAccounts={[]}
        today={STALE_DAY}
      />,
    );

    click("Dispose");
    expect(await screen.findByLabelText("Tanggal disposal (WIB)")).toHaveValue(
      TODAY_WIB,
    );
  });

  it("invoice: issue date is today and due date is 30 days later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(JUST_PAST_MIDNIGHT_WIB);
    render(<NewInvoiceDialog companies={[COMPANY]} today={STALE_DAY} />);

    click("Faktur Baru");
    expect(await screen.findByLabelText("Tanggal terbit (WIB)")).toHaveValue(
      TODAY_WIB,
    );
    expect(field("Jatuh tempo (WIB)")).toHaveValue("2026-12-29");
  });

  it("depreciation: period is the current month", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(JUST_PAST_MIDNIGHT_WIB);
    render(<RunDepreciationDialog period="2026-10" />);

    click("Jalankan Penyusutan");
    expect(
      await screen.findByLabelText("Sampai periode (YYYY-MM)"),
    ).toHaveValue("2026-11");
  });

  it("journal: entry date is today", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(JUST_PAST_MIDNIGHT_WIB);
    render(<NewEntryDialog accounts={ACCOUNTS} defaultDate={STALE_DAY} />);

    click("Entri Baru");
    expect(await screen.findByLabelText("Tanggal entri (WIB)")).toHaveValue(
      TODAY_WIB,
    );
  });

  it("payroll: period is the current month and year", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(MID_NOVEMBER_UTC);
    render(
      <RunPayrollDialog now={new Date("2026-10-15T12:00:00Z").getTime()} />,
    );

    click("Jalankan Payroll");
    expect(await screen.findByLabelText("Bulan")).toHaveValue("11");
    expect(field("Tahun")).toHaveValue(2026);
  });

  it("POS checkout: transaction date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(JUST_PAST_MIDNIGHT_WIB);
    render(
      <ProductGrid
        products={[
          { id: "p1", name: "Kopi", sku: "K-1", price: 5000, stockQty: 5 },
        ]}
        today={STALE_DAY}
      />,
    );

    click("Tambah Kopi ke keranjang, stok 5");
    click("Checkout");
    expect(await screen.findByLabelText("Tanggal transaksi (WIB)")).toHaveValue(
      TODAY_WIB,
    );
  });
});

describe("cloud file list", () => {
  const folders = [
    { id: "f1", name: "Dokumen" },
    { id: "f2", name: "Kontrak" },
  ];
  const files = [
    {
      id: "x1",
      fileName: "laporan.pdf",
      mimeType: "application/pdf",
      size: "12 KB",
      uploadedAt: "2026-01-02",
    },
  ];

  it("is a named list whose folder entries are links", () => {
    render(<CloudBrowser folderId={null} folders={folders} files={files} />);
    const list = screen.getByRole("list", { name: "Isi folder" });
    expect(list.tagName).toBe("UL");
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(
      within(list)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["Dokumen", "Kontrak"]);
    expect(within(list).getByRole("link", { name: "Dokumen" })).toHaveAttribute(
      "href",
      "/cloud?f=f1",
    );
    // Hand-written list roles must not come back: on a link they replace "link".
    expect(list.querySelectorAll('[role="listitem"]')).toHaveLength(0);
    expect(
      within(list).getByRole("button", { name: "Hapus laporan.pdf" }),
    ).toBeInTheDocument();
  });

  it("subfolder: the parent link is a list item and a link", () => {
    render(
      <CloudBrowser
        folderId="f1"
        parentFolderId={null}
        folders={[]}
        files={files}
      />,
    );
    const list = screen.getByRole("list", { name: "Isi folder" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(
      within(list).getByRole("link", { name: "Folder induk" }),
    ).toHaveAttribute("href", "/cloud");
  });

  it("empty folder: list holds the parent link, banner follows outside", () => {
    render(
      <CloudBrowser
        folderId="f1"
        parentFolderId={null}
        folders={[]}
        files={[]}
      />,
    );
    // A list holding only the banner is announced as "list, 1 item".
    const list = screen.getByRole("list", { name: "Isi folder" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent("Folder induk");
    expect(list).not.toContainElement(screen.getByText("Folder kosong"));
  });
});

describe("error boundary for the signed-in area", () => {
  it("says the page failed and offers Coba lagi, which retries", async () => {
    const { default: AppError } = await import("@/app/(app)/error");
    const retry = vi.fn();

    render(<AppError error={new Error("boom")} retry={retry} />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Halaman gagal ditampilkan",
    );
    click("Coba lagi");
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
