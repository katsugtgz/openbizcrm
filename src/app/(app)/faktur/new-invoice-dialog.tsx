"use client";

import { useMemo, useRef, useState } from "react";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { computeLineTotals, floorTax } from "@/lib/invoicing/totals";
import { formatIDR } from "@/lib/money";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { useOpenTimeValue } from "@/hooks/use-open-time-value";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { createInvoiceAction } from "./actions";

interface CompanyOption {
  id: string;
  name: string;
}

interface Item {
  /** Key React stabil (identitas item, bukan indeks) — tidak dikirim ke server. */
  key: string;
  description: string;
  qty: string;
  unitPrice: string;
}

const EMPTY: Omit<Item, "key"> = { description: "", qty: "1", unitPrice: "" };
const INITIAL_ITEMS: Item[] = [{ key: "0", ...EMPTY }];

/** formatIDR melempar untuk angka di atas batas aman number; total seperti itu tampil "—". */
function idrOrDash(amount: number): string {
  return Number.isSafeInteger(amount) ? formatIDR(amount) : "—";
}

/** Live totals via totals.ts (pure) — angka identik dengan server. */
export function NewInvoiceDialog({
  companies,
  today,
}: {
  companies: CompanyOption[];
  /** Tanggal WIB dari server; nilai awal sama di server dan di klien. */
  today: string;
}) {
  const [open, setOpen] = useState(false);
  const [companyId, setCompanyId] = useState("");
  const [taxPct, setTaxPct] = useState("0");
  const [items, setItems] = useState(INITIAL_ITEMS);
  // Penghitung key item baru; di ref agar aman saat Fast Refresh.
  const nextKey = useRef(INITIAL_ITEMS.length);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const issueDate = useOpenTimeValue(today, () => jakartaDateISO(new Date()));

  const totals = useMemo(() => {
    let subtotal = 0;
    let ok = items.length > 0;
    // Ada item yang belum lengkap (dibedakan dari total yang terlalu besar
    // supaya pesan kesalahan saat simpan tidak menyesatkan).
    let incomplete = items.length === 0;
    for (const it of items) {
      // digit-only sama dengan server (cubic r2: "1e3"/spasi lolos
      // Number() tapi ditolak parseIDRInput — jangan tampilkan total
      // yang pasti gagal submit). Cek dengan regex: parseIDRInput melempar
      // untuk ""/bukan digit, jadi harga kosong tidak boleh crash saat render.
      // Qty kosong lolos validasi asli form (tidak ada `required`): hitung
      // sebagai item belum lengkap, bukan total yang terlalu besar.
      if (
        !it.description.trim() ||
        !/^[1-9]\d*$/.test(it.qty) ||
        !/^\d+$/.test(it.unitPrice)
      ) {
        ok = false;
        incomplete = true;
        continue;
      }
      const qty = Number(it.qty);
      // An empty, 0, negative or fractional qty means the item is not
      // complete yet, not a total that is too large, so it must not reach
      // the "batas aman" message.
      if (!Number.isInteger(qty) || qty <= 0) {
        ok = false;
        incomplete = true;
        continue;
      }
      try {
        subtotal += computeLineTotals(qty, Number(it.unitPrice), 0).lineTotal;
      } catch {
        // Numbers too large: unit price, qty above the DB column limit, or
        // qty × price: the "batas aman" message is meant for exactly this.
        ok = false;
      }
    }
    try {
      const taxAmount = floorTax(subtotal, Number(taxPct || "0"));
      // cubic r2: total melebihi MAX_SAFE → formatIDR melempar; tampilkan
      // sebagai invalid, bukan crash
      if (!Number.isSafeInteger(subtotal + taxAmount)) ok = false;
      return {
        subtotal,
        taxAmount,
        total: subtotal + taxAmount,
        ok,
        incomplete,
      };
    } catch {
      return { subtotal, taxAmount: 0, total: subtotal, ok: false, incomplete };
    }
  }, [items, taxPct]);

  function setItem(i: number, patch: Partial<Item>) {
    setItems((prev) =>
      prev.map((it, j) => (j === i ? { ...it, ...patch } : it)),
    );
  }

  function resetDraft() {
    setItems(INITIAL_ITEMS);
    setCompanyId("");
    setTaxPct("0");
  }

  // Batal/X/Escape harus bersihkan draft juga — buka ulang tidak boleh
  // menampilkan faktur lama (cubic r2). Selama penyimpanan masih berjalan draf
  // dipertahankan, supaya isinya tetap ada kalau penyimpanan gagal.
  function handleOpenChange(next: boolean) {
    setOpen(next);
    issueDate.onOpen(next);
    if (!next && !pending) resetDraft();
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!companyId) {
      toast.error("Pilih perusahaan terlebih dahulu.");
      return;
    }
    if (items.length === 0 || totals.incomplete) {
      toast.error("Lengkapi minimal 1 item (deskripsi, qty, harga).");
      return;
    }
    if (!totals.ok) {
      toast.error(
        "Total faktur melebihi batas aman. Kurangi jumlah atau harga item.",
      );
      return;
    }
    const formData = new FormData(e.currentTarget);
    formData.set("companyId", companyId);
    formData.set(
      "items",
      JSON.stringify(
        items.map((it) => ({
          description: it.description,
          qty: it.qty,
          unitPrice: it.unitPrice,
        })),
      ),
    );
    startTransition(async () => {
      const result = await createInvoiceAction(formData);
      if (result.ok) {
        setOpen(false);
        resetDraft();
        toast.success("Faktur draft dibuat.");
        if (result.redirectTo) router.push(result.redirectTo);
      } else {
        toast.error(result.error ?? "Gagal.");
      }
    });
  }

  const dueDate = jakartaDateISO(
    new Date(Date.parse(`${issueDate.value}T00:00:00Z`) + 30 * 86_400_000),
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button>Faktur Baru</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Faktur Baru</DialogTitle>
            <DialogDescription>
              Tersimpan draft; kirim untuk posting jurnal piutang.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="inv-company">Perusahaan</Label>
              <NativeSelect
                id="inv-company"
                value={companyId}
                onChange={(e) => setCompanyId(e.target.value)}
                aria-label="Perusahaan faktur"
              >
                <option value="">Pilih perusahaan…</option>
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="inv-tax">PPN (%)</Label>
              <Input
                id="inv-tax"
                name="taxPct"
                type="number"
                min={0}
                max={100}
                step={1}
                value={taxPct}
                onChange={(e) => setTaxPct(e.target.value)}
                className="tabular-nums"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="inv-issue">Tanggal terbit</Label>
              <Input
                id="inv-issue"
                name="issueDate"
                type="date"
                required
                defaultValue={issueDate.value}
                aria-label="Tanggal terbit (WIB)"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="inv-due">Jatuh tempo</Label>
              <Input
                id="inv-due"
                name="dueDate"
                type="date"
                required
                defaultValue={dueDate}
                aria-label="Jatuh tempo (WIB)"
              />
            </div>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">Item</p>
            {items.map((it, i) => (
              <div key={it.key} className="grid grid-cols-[2fr_70px_1fr] gap-2">
                <Input
                  value={it.description}
                  onChange={(e) => setItem(i, { description: e.target.value })}
                  placeholder={`Deskripsi item ${i + 1}`}
                  aria-label={`Deskripsi item ${i + 1}`}
                />
                <Input
                  type="number"
                  min={1}
                  step={1}
                  value={it.qty}
                  onChange={(e) => setItem(i, { qty: e.target.value })}
                  aria-label={`Qty item ${i + 1}`}
                  className="tabular-nums"
                />
                <Input
                  inputMode="numeric"
                  value={it.unitPrice}
                  onChange={(e) => setItem(i, { unitPrice: e.target.value })}
                  placeholder="Harga (Rp)"
                  aria-label={`Harga item ${i + 1}`}
                  className="tabular-nums"
                />
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const item = { key: String(nextKey.current++), ...EMPTY };
                setItems((p) => [...p, item]);
              }}
            >
              + Item
            </Button>
            {items.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ml-2"
                onClick={() => setItems((p) => p.slice(0, -1))}
              >
                − Item terakhir
              </Button>
            )}
          </div>
          <div
            role="status"
            aria-live="polite"
            className="space-y-1 rounded-md border p-3 text-sm"
          >
            <p className="flex justify-between tabular-nums">
              <span>Subtotal</span>
              <span>{idrOrDash(totals.subtotal)}</span>
            </p>
            <p className="flex justify-between tabular-nums">
              <span>PPN {taxPct || 0}%</span>
              <span>{idrOrDash(totals.taxAmount)}</span>
            </p>
            <p className="flex justify-between border-t pt-1 font-semibold tabular-nums">
              <span>Total</span>
              <span>{idrOrDash(totals.total)}</span>
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="inv-notes">Catatan</Label>
            <Input id="inv-notes" name="notes" placeholder="Opsional" />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
            >
              Batal
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Menyimpan..." : "Simpan Draft"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
