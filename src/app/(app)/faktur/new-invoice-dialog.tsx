"use client";

import { useMemo, useRef, useState } from "react";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { computeDocumentTotals, floorTax } from "@/lib/invoicing/totals";
import { formatIDRTotal } from "@/lib/money";
import { jakartaDateISO } from "@/lib/date";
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

interface InvoiceDraftTotals {
  subtotal: number;
  taxAmount: number;
  total: number;
  ok: boolean;
  incomplete: boolean;
}

function computeInvoiceDraftTotals(
  items: Item[],
  taxPct: string,
): InvoiceDraftTotals {
  const parsedItems: { qty: number; unitPrice: number }[] = [];
  // Ada item yang belum lengkap (dibedakan dari total yang terlalu besar
  // supaya pesan kesalahan saat simpan tidak menyesatkan).
  let incomplete = items.length === 0;
  for (const it of items) {
    // Same rule as the server (actions.ts): qty is digits only and at least
    // 1 ("01" is valid there), price is digits only (cubic r2: "1e3" and
    // spaces pass Number() but parseIDRInput rejects them, so never show a
    // total that cannot be submitted). An empty price must not crash the
    // render, and an empty qty passes the form's own validation (no
    // `required`): both count as an item that is not complete yet, not as
    // a total that is too large.
    if (
      !it.description.trim() ||
      !/^\d+$/.test(it.qty) ||
      Number(it.qty) < 1 ||
      !/^\d+$/.test(it.unitPrice)
    ) {
      incomplete = true;
      continue;
    }
    parsedItems.push({ qty: Number(it.qty), unitPrice: Number(it.unitPrice) });
  }
  const parsedTax = Number(taxPct || "0");
  try {
    const doc = computeDocumentTotals(parsedItems, parsedTax);
    return {
      subtotal: doc.subtotal,
      taxAmount: doc.taxAmount,
      total: doc.total,
      ok: !incomplete && parsedItems.length > 0,
      incomplete,
    };
  } catch {
    try {
      const sub = computeDocumentTotals(parsedItems, 0);
      let taxAmount = Number.NaN;
      try {
        taxAmount = floorTax(sub.subtotal, parsedTax);
      } catch {
        taxAmount = Number.NaN;
      }
      return {
        subtotal: sub.subtotal,
        taxAmount,
        total: Number.NaN,
        ok: false,
        incomplete,
      };
    } catch {
      return {
        subtotal: Number.NaN,
        taxAmount: parsedTax === 0 ? 0 : Number.NaN,
        total: Number.NaN,
        ok: false,
        incomplete,
      };
    }
  }
}

function InvoiceItemsSection({
  items,
  onUpdateItem,
  onAddItem,
  onRemoveLastItem,
}: {
  items: Item[];
  onUpdateItem: (index: number, patch: Partial<Item>) => void;
  onAddItem: () => void;
  onRemoveLastItem: () => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Item</p>
      {items.map((it, i) => (
        <div key={it.key} className="grid grid-cols-[2fr_70px_1fr] gap-2">
          <Input
            value={it.description}
            onChange={(e) => onUpdateItem(i, { description: e.target.value })}
            placeholder={`Deskripsi item ${i + 1}`}
            aria-label={`Deskripsi item ${i + 1}`}
          />
          <Input
            type="number"
            min={1}
            step={1}
            value={it.qty}
            onChange={(e) => onUpdateItem(i, { qty: e.target.value })}
            aria-label={`Qty item ${i + 1}`}
            className="tabular-nums"
          />
          <Input
            inputMode="numeric"
            value={it.unitPrice}
            onChange={(e) => onUpdateItem(i, { unitPrice: e.target.value })}
            placeholder="Harga (Rp)"
            aria-label={`Harga item ${i + 1}`}
            className="tabular-nums"
          />
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" onClick={onAddItem}>
        + Item
      </Button>
      {items.length > 1 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-2"
          onClick={onRemoveLastItem}
        >
          − Item terakhir
        </Button>
      )}
    </div>
  );
}

function InvoiceTotalsSummary({
  totals,
  taxPct,
}: {
  totals: InvoiceDraftTotals;
  taxPct: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="space-y-1 rounded-md border p-3 text-sm"
    >
      <p className="flex justify-between tabular-nums">
        <span>Subtotal</span>
        <span>{formatIDRTotal(totals.subtotal)}</span>
      </p>
      <p className="flex justify-between tabular-nums">
        <span>PPN {taxPct || 0}%</span>
        <span>{formatIDRTotal(totals.taxAmount)}</span>
      </p>
      <p className="flex justify-between border-t pt-1 font-semibold tabular-nums">
        <span>Total</span>
        <span>{formatIDRTotal(totals.total)}</span>
      </p>
    </div>
  );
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

  const totals = useMemo(
    () => computeInvoiceDraftTotals(items, taxPct),
    [items, taxPct],
  );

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
        toast.success("Faktur draf dibuat.");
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
              Tersimpan sebagai draf; kirim untuk posting jurnal piutang.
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
          <InvoiceItemsSection
            items={items}
            onUpdateItem={setItem}
            onAddItem={() => {
              const item = { key: String(nextKey.current++), ...EMPTY };
              setItems((p) => [...p, item]);
            }}
            onRemoveLastItem={() => setItems((p) => p.slice(0, -1))}
          />
          <InvoiceTotalsSummary totals={totals} taxPct={taxPct} />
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
              {pending ? "Menyimpan..." : "Simpan Draf"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
