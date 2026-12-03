"use client";

import type { ReactNode } from "react";
import { useMemo, useState, useTransition } from "react";
import { Minus, Package, Plus, ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import { floorTax } from "@/lib/invoicing/totals";
import { formatIDR } from "@/lib/money";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useOpenTimeValue } from "@/hooks/use-open-time-value";
import { checkoutAction } from "./actions";

interface Product {
  id: string;
  name: string;
  sku: string;
  price: number;
  stockQty: number;
}

/** Satu baris keranjang: produk yang masih ada di katalog beserta jumlahnya. */
interface CartItem {
  product: Product;
  qty: number;
}

/** Keranjang setelah satu unit `p` ditambah; `null` bila stok tidak cukup. */
function withOneAdded(cart: Map<string, number>, p: Product) {
  const cur = cart.get(p.id) ?? 0;
  if (cur + 1 > p.stockQty) return null;
  const next = new Map(cart);
  next.set(p.id, cur + 1);
  return next;
}

export function ProductGrid({
  products,
  today,
  emptyCatalogAction,
  recentSalesSlot,
  restockSlot,
}: {
  products: Product[];
  /** Tanggal WIB "YYYY-MM-DD" dari server; nilai awal sama di server dan klien. */
  today: string;
  emptyCatalogAction?: ReactNode;
  recentSalesSlot?: ReactNode;
  restockSlot?: ReactNode;
}) {
  const [cart, setCart] = useState<Map<string, number>>(new Map());
  const [taxPct, setTaxPct] = useState("0");
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const checkoutDate = useOpenTimeValue(today, () =>
    jakartaDateISO(new Date()),
  );
  const [pending, startTransition] = useTransition();

  const cartItems = useMemo(
    () =>
      [...cart.entries()]
        .map(([id, qty]) => ({
          product: products.find((p) => p.id === id)!,
          qty,
        }))
        .filter((x) => x.product),
    [cart, products],
  );
  const subtotal = cartItems.reduce((s, x) => s + x.product.price * x.qty, 0);
  const unsafe = (v: number) => !Number.isSafeInteger(v);
  const taxAmount = useMemo(() => {
    try {
      return floorTax(subtotal, Number(taxPct || "0"));
    } catch {
      return 0;
    }
  }, [subtotal, taxPct]);
  const total = subtotal + taxAmount;
  const totalsUsable =
    !unsafe(subtotal) && !unsafe(taxAmount) && !unsafe(total);

  function addToCart(p: Product) {
    // Toast diputus di handler: updater harus murni, karena StrictMode
    // menjalankannya dua kali.
    if (!withOneAdded(cart, p)) {
      toast.error(`Stok ${p.name} hanya ${p.stockQty}.`);
      return;
    }
    setCart((prev) => withOneAdded(prev, p) ?? prev);
  }

  function dec(id: string) {
    setCart((prev) => {
      const next = new Map(prev);
      const cur = next.get(id) ?? 0;
      if (cur <= 1) next.delete(id);
      else next.set(id, cur - 1);
      return next;
    });
  }

  function confirmCheckout(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    formData.set(
      "items",
      JSON.stringify(
        cartItems.map((x) => ({ productId: x.product.id, qty: x.qty })),
      ),
    );
    startTransition(async () => {
      const result = await checkoutAction(formData);
      if (result.ok) {
        setCheckoutOpen(false);
        setCart(new Map());
        toast.success(result.message ?? "Checkout berhasil.");
      } else {
        toast.error(result.error ?? "Gagal.");
      }
    });
  }

  return (
    // grid-cols-1 juga di bawah lg: kolom ponsel boleh menyempit
    // (minmax(0,1fr)), jadi nama produk yang panjang dipotong di dalam kartu
    // dan tidak melebarkan halaman.
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <ProductCatalog
        products={products}
        cart={cart}
        onAdd={addToCart}
        emptyCatalogAction={emptyCatalogAction}
      />

      <div className="space-y-6 lg:sticky lg:top-20 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <CartPanel
          items={cartItems}
          hasProducts={products.length > 0}
          unsafe={unsafe}
          subtotal={subtotal}
          taxAmount={taxAmount}
          total={total}
          totalsUsable={totalsUsable}
          onDec={dec}
          onAdd={addToCart}
          onClear={() => setCart(new Map())}
          onCheckout={() => {
            setCheckoutOpen(true);
            checkoutDate.onOpen(true);
          }}
        />

        {restockSlot}
      </div>

      {recentSalesSlot && (
        <div className="lg:col-start-1">{recentSalesSlot}</div>
      )}

      <CheckoutDialog
        open={checkoutOpen}
        onOpenChange={(next) => {
          setCheckoutOpen(next);
          checkoutDate.onOpen(next);
        }}
        itemCount={cartItems.length}
        total={total}
        totalsUsable={totalsUsable}
        taxPct={taxPct}
        onTaxPctChange={setTaxPct}
        dateValue={checkoutDate.value}
        pending={pending}
        onSubmit={confirmCheckout}
      />
    </div>
  );
}

function ProductCard({
  product: p,
  inCart,
  onAdd,
}: {
  product: Product;
  inCart: number;
  onAdd: (p: Product) => void;
}) {
  const outOfStock = p.stockQty === 0;
  const lowStock = p.stockQty > 0 && p.stockQty <= 5;
  return (
    <button
      type="button"
      onClick={() => onAdd(p)}
      disabled={outOfStock}
      className="group relative flex flex-col justify-between gap-3 rounded-xl border border-border bg-muted/35 p-4 text-left transition-[border-color,background-color,box-shadow,opacity] duration-150 hover:border-border-strong hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-55 dark:bg-background/60"
      aria-label={`Tambah ${p.name} ke keranjang, stok ${p.stockQty}`}
    >
      {/* Only phrasing content is allowed inside <button>: use <span>. */}
      <span className="flex w-full items-start justify-between gap-2">
        <span className="min-w-0">
          <span className="block truncate font-heading text-sm font-semibold text-foreground">
            {p.name}
          </span>
          <span className="font-mono text-[11px] text-muted-foreground">
            {p.sku}
          </span>
        </span>
        {inCart > 0 && (
          <Badge variant="info" className="tabular-nums">
            ×{inCart}
          </Badge>
        )}
      </span>

      {/* flex-wrap: harga panjang + badge stok tidak muat pada kartu sempit. */}
      <span className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-1">
        <span className="font-heading text-sm font-semibold tabular-nums text-foreground">
          {formatIDR(p.price)}
        </span>
        <Badge
          variant={
            outOfStock ? "destructive" : lowStock ? "warning" : "success"
          }
          dot
        >
          Stok {p.stockQty}
        </Badge>
      </span>
    </button>
  );
}

function ProductCatalog({
  products,
  cart,
  onAdd,
  emptyCatalogAction,
}: {
  products: Product[];
  cart: Map<string, number>;
  onAdd: (p: Product) => void;
  emptyCatalogAction?: ReactNode;
}) {
  return (
    <Card className="lg:col-start-1">
      <CardHeader>
        <CardTitle>Katalog Produk</CardTitle>
        {products.length > 0 && (
          <CardDescription>
            {products.length} produk terdaftar — klik kartu untuk menambah ke
            keranjang.
          </CardDescription>
        )}
      </CardHeader>
      <CardContent>
        {products.length === 0 ? (
          <EmptyState
            icon={Package}
            title="Belum ada produk"
            description="Tambahkan produk pertama untuk mulai mencatat penjualan di kasir."
            action={emptyCatalogAction}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {products.map((p) => (
              <ProductCard
                key={p.id}
                product={p}
                inCart={cart.get(p.id) ?? 0}
                onAdd={onAdd}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function CartPanel({
  items,
  hasProducts,
  unsafe,
  subtotal,
  taxAmount,
  total,
  totalsUsable,
  onDec,
  onAdd,
  onClear,
  onCheckout,
}: {
  items: CartItem[];
  hasProducts: boolean;
  unsafe: (v: number) => boolean;
  subtotal: number;
  taxAmount: number;
  total: number;
  totalsUsable: boolean;
  onDec: (id: string) => void;
  onAdd: (p: Product) => void;
  onClear: () => void;
  onCheckout: () => void;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2">
            <ShoppingCart
              className="size-4 text-brand-text"
              aria-hidden="true"
            />
            Keranjang
          </CardTitle>
          <CardDescription>
            {!hasProducts
              ? "Tambahkan produk terlebih dahulu untuk memulai transaksi."
              : items.length === 0
                ? "Klik kartu produk di katalog untuk menambah ke keranjang."
                : `${items.reduce((s, x) => s + x.qty, 0)} item dipilih.`}
          </CardDescription>
        </div>
        {hasProducts && (
          // Tetap terpasang saat keranjang kosong, dan memakai aria-disabled
          // (bukan disabled): tombol yang jadi disabled diblur peramban, jadi
          // fokus papan ketik tetap jatuh ke body saat keranjang dikosongkan.
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-disabled={items.length === 0}
            className="aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
            onClick={() => {
              if (items.length > 0) onClear();
            }}
          >
            Kosongkan
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Di desktop daftar item menggulir sendiri supaya tombol Checkout
            tetap terlihat walau keranjang panjang dan kolomnya sticky: sisakan
            ruang untuk header halaman, judul + total keranjang, dan tombolnya.
            Batas bawah 8rem: di jendela yang lebih pendek daftar tetap
            menampilkan beberapa baris dan halaman yang menggulir. */}
        {items.length > 0 && (
          <ul className="divide-y divide-border lg:max-h-[max(8rem,calc(100dvh-29rem))] lg:overflow-y-auto">
            {items.map(({ product, qty }) => (
              // Nama tidak menyusut sampai hilang di kolom sempit: minimal
              // 7rem, dan harga pindah ke baris kedua kalau tidak muat.
              <li
                key={product.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 text-sm first:pt-0 last:pb-0"
              >
                <span className="min-w-[7rem] flex-1 truncate font-medium text-foreground">
                  {product.name}
                </span>
                <span className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-xs"
                    onClick={() => onDec(product.id)}
                    aria-label={`Kurangi ${product.name}`}
                  >
                    <Minus className="size-3" aria-hidden="true" />
                  </Button>
                  <span className="w-7 text-center text-xs font-semibold tabular-nums">
                    {qty}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-xs"
                    onClick={() => onAdd(product)}
                    aria-label={`Tambah ${product.name}`}
                  >
                    <Plus className="size-3" aria-hidden="true" />
                  </Button>
                </span>
                <span className="ml-auto w-28 text-right text-xs font-medium tabular-nums">
                  {unsafe(product.price * qty)
                    ? "—"
                    : formatIDR(product.price * qty)}
                </span>
              </li>
            ))}
          </ul>
        )}

        {totalsUsable ? (
          <div className="space-y-1.5 rounded-xl border border-border bg-muted/40 p-3.5 text-sm tabular-nums dark:bg-background/60">
            <p className="flex justify-between text-xs text-muted-foreground">
              <span>Subtotal</span>
              <span>{formatIDR(subtotal)}</span>
            </p>
            <p className="flex justify-between text-xs text-muted-foreground">
              <span>PPN</span>
              <span>{formatIDR(taxAmount)}</span>
            </p>
            <p className="flex justify-between border-t border-border pt-2 font-heading text-base font-semibold text-foreground">
              <span>Total</span>
              <span>{formatIDR(total)}</span>
            </p>
          </div>
        ) : (
          <p className="rounded-xl border border-status-error-border bg-status-error-bg px-3.5 py-2.5 text-xs text-status-error-fg">
            Total keranjang melebihi batas aman. Kurangi jumlah item.
          </p>
        )}

        <Button
          className="w-full"
          size="lg"
          disabled={items.length === 0 || !totalsUsable}
          onClick={onCheckout}
        >
          Checkout
        </Button>
      </CardContent>
    </Card>
  );
}

function CheckoutDialog({
  open,
  onOpenChange,
  itemCount,
  total,
  totalsUsable,
  taxPct,
  onTaxPctChange,
  dateValue,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  itemCount: number;
  total: number;
  totalsUsable: boolean;
  taxPct: string;
  onTaxPctChange: (value: string) => void;
  dateValue: string;
  pending: boolean;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={onSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Konfirmasi Checkout</DialogTitle>
            <DialogDescription>
              {itemCount} produk, stok dipotong, jurnal tercatat otomatis.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-xl border border-border bg-muted/40 px-4 py-3 dark:bg-background/60">
            <p className="text-xs text-muted-foreground">Total Bayar</p>
            <p className="font-heading text-2xl font-bold tabular-nums text-foreground">
              {totalsUsable ? formatIDR(total) : "—"}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="pos-pay">Metode bayar</Label>
              <NativeSelect
                id="pos-pay"
                name="paymentMethod"
                defaultValue="cash"
                aria-label="Metode bayar"
              >
                <option value="cash">Kas</option>
                <option value="transfer">Transfer</option>
                <option value="qris">QRIS</option>
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="pos-date">Tanggal</Label>
              <Input
                id="pos-date"
                name="date"
                type="date"
                required
                defaultValue={dateValue}
                aria-label="Tanggal transaksi (WIB)"
              />
            </div>
            <div className="col-span-2 space-y-2">
              <Label htmlFor="pos-tax">PPN (%)</Label>
              <Input
                id="pos-tax"
                name="taxPct"
                type="number"
                min={0}
                max={100}
                step={1}
                value={taxPct}
                onChange={(e) => onTaxPctChange(e.target.value)}
                className="tabular-nums"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Batal
            </Button>
            <Button type="submit" disabled={pending}>
              {pending
                ? "Memproses…"
                : totalsUsable
                  ? `Bayar ${formatIDR(total)}`
                  : "Bayar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
