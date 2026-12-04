"use client";

import { useState } from "react";
import { useTransition } from "react";
import { toast } from "sonner";
import { formatIDR } from "@/lib/money";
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
import { jakartaDateISO } from "@/lib/attendance/rules";
import { useOpenTimeValue } from "@/hooks/use-open-time-value";
import { recordPaymentAction } from "./actions";

export function PaymentDialog({
  invoiceId,
  remaining,
  today,
}: {
  invoiceId: string;
  remaining: number;
  /** Tanggal WIB dari server; nilai awal sama di server dan di klien. */
  today: string;
}) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(remaining));
  const paidDate = useOpenTimeValue(today, () => jakartaDateISO(new Date()));
  const [pending, startTransition] = useTransition();

  function handleOpenChange(next: boolean) {
    setOpen(next);
    paidDate.onOpen(next);
    if (next) {
      // Sisa tagihan dibaca ulang setiap kali dibuka, bukan membawa nominal
      // dari pembayaran sebelumnya.
      setAmount(String(remaining));
    }
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    formData.set("invoiceId", invoiceId);
    startTransition(async () => {
      const result = await recordPaymentAction(formData);
      if (result.ok) {
        setOpen(false);
        toast.success("Pembayaran dicatat.");
      } else {
        toast.error(result.error ?? "Gagal.");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button size="sm">Catat Pembayaran</Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Catat Pembayaran</DialogTitle>
            <DialogDescription>
              Sisa tagihan {formatIDR(remaining)}. Overpayment ditolak. Jurnal
              kas/AR posted otomatis.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="pay-amount">Jumlah (Rp)</Label>
            <Input
              id="pay-amount"
              name="amount"
              inputMode="numeric"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="tabular-nums"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="pay-method">Metode</Label>
              <NativeSelect
                id="pay-method"
                name="method"
                defaultValue="transfer"
                aria-label="Metode pembayaran"
              >
                <option value="transfer">Transfer</option>
                <option value="cash">Kas</option>
                <option value="qris">QRIS</option>
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="pay-date">Tanggal bayar</Label>
              <Input
                id="pay-date"
                name="paidAt"
                type="date"
                required
                defaultValue={paidDate.value}
                aria-label="Tanggal bayar (WIB)"
              />
            </div>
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
              {pending ? "Memproses…" : "Simpan"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
