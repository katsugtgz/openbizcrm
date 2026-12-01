import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";

/**
 * Keranjang kasir: batas stok, tombol kurung, dan isi yang dikirim ke server
 * action. Server action menyentuh database, jadi diganti spy.
 */
type Wire = FormData;
type Reply = { ok: boolean; message?: string; error?: string };
const wire = vi.hoisted(() => ({
  checkoutAction: vi.fn<(fd: Wire) => Promise<Reply>>(async () => ({
    ok: true,
  })),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/app/(app)/pos/actions", () => ({
  checkoutAction: wire.checkoutAction,
}));

import { ProductGrid } from "@/app/(app)/pos/product-grid";

const KOPI = { id: "p1", name: "Kopi", sku: "K-1", price: 5000, stockQty: 2 };
const TEH = { id: "p2", name: "Teh", sku: "T-1", price: 3000, stockQty: 4 };
const TODAY_WIB = "2026-11-29";
const EMPTY_CART = "Klik kartu produk di katalog untuk menambah ke keranjang.";

const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const addAllKopi = () => {
  click("Tambah Kopi ke keranjang, stok 2");
  click("Tambah Kopi ke keranjang, stok 2");
};
// Tombol "+" di dalam daftar keranjang.
const clickPlusInCart = () => click("Tambah Kopi");
const quantityInCart = () =>
  within(screen.getByRole("listitem")).getByText("2").textContent;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("product cards", () => {
  it("disables the card of a product that is out of stock", () => {
    render(
      <ProductGrid
        products={[KOPI, { ...TEH, stockQty: 0 }]}
        today={TODAY_WIB}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Tambah Teh ke keranjang, stok 0" }),
    ).toBeDisabled();
  });
});

describe("stock limit in the cart", () => {
  it("shows the stock toast once when one unit more than stock is added", () => {
    render(<ProductGrid products={[KOPI]} today={TODAY_WIB} />);
    addAllKopi();
    clickPlusInCart();

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Stok Kopi hanya 2.");
    expect(quantityInCart()).toBe("2");
  });

  it("shows the stock toast once under StrictMode too", () => {
    render(
      <StrictMode>
        <ProductGrid products={[KOPI]} today={TODAY_WIB} />
      </StrictMode>,
    );
    addAllKopi();
    clickPlusInCart();

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(quantityInCart()).toBe("2");
  });
});

describe("cart panel", () => {
  it("removes the last unit with the minus button and empties with Kosongkan", () => {
    render(<ProductGrid products={[KOPI, TEH]} today={TODAY_WIB} />);
    addAllKopi();
    click("Tambah Teh ke keranjang, stok 4");
    expect(screen.getByText("3 item dipilih.")).toBeInTheDocument();

    click("Kurangi Teh");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("2 item dipilih.")).toBeInTheDocument();

    click("Kosongkan");
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.getByText(EMPTY_CART)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Checkout" })).toBeDisabled();
  });

  it("keeps Kosongkan in place and focused after the cart is cleared", () => {
    render(<ProductGrid products={[KOPI]} today={TODAY_WIB} />);
    click("Tambah Kopi ke keranjang, stok 2");
    const clear = screen.getByRole("button", { name: "Kosongkan" });
    clear.focus();
    fireEvent.click(clear);

    // Tombol tidak lepas bersama isi keranjang dan tidak jadi disabled asli
    // (peramban melepas fokus dari elemen disabled), jadi fokus tetap di sini.
    expect(screen.getByRole("button", { name: "Kosongkan" })).toBe(clear);
    expect(clear).toHaveFocus();
    expect(clear).toHaveAttribute("aria-disabled", "true");
    expect(clear).not.toHaveAttribute("disabled");
  });

  it("sends items, tax and date to the checkout action, then clears the cart", async () => {
    wire.checkoutAction.mockResolvedValueOnce({
      ok: true,
      message: "Struk S-1 terbit.",
    });
    render(<ProductGrid products={[KOPI]} today={TODAY_WIB} />);
    addAllKopi();
    click("Checkout");
    fireEvent.change(screen.getByLabelText("PPN (%)"), {
      target: { value: "11" },
    });
    expect(screen.getByText("Rp1.100")).toBeInTheDocument();
    click("Bayar Rp11.100");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [fd] = wire.checkoutAction.mock.calls[0];
    expect(JSON.parse(String(fd.get("items")))).toEqual([
      { productId: "p1", qty: 2 },
    ]);
    expect(fd.get("paymentMethod")).toBe("cash");
    expect(fd.get("taxPct")).toBe("11");
    expect(String(fd.get("date"))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(toast.success).toHaveBeenCalledWith("Struk S-1 terbit.");
    expect(screen.getByText(EMPTY_CART)).toBeInTheDocument();
  });

  it("keeps the dialog and the cart when checkout fails", async () => {
    wire.checkoutAction.mockResolvedValueOnce({
      ok: false,
      error: "Stok tidak cukup.",
    });
    render(<ProductGrid products={[KOPI]} today={TODAY_WIB} />);
    click("Tambah Kopi ke keranjang, stok 2");
    click("Checkout");
    click("Bayar Rp5.000");

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Stok tidak cukup."),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("1 item dipilih.")).toBeInTheDocument();
  });

  it("Batal closes the dialog without calling the checkout action", () => {
    render(<ProductGrid products={[KOPI]} today={TODAY_WIB} />);
    click("Tambah Kopi ke keranjang, stok 2");
    click("Checkout");
    click("Batal");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(wire.checkoutAction).not.toHaveBeenCalled();
    expect(screen.getByText("1 item dipilih.")).toBeInTheDocument();
  });
});
