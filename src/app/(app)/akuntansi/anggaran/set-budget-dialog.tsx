"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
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
import { setBudgetAction } from "../actions";

interface AccountOption {
  id: string;
  code: string;
  name: string;
}

/** Admin-only: set/ubah anggaran satu akun beban untuk satu periode. */
export function SetBudgetDialog({
  isAdmin,
  expenseAccounts,
  period,
}: {
  isAdmin: boolean;
  expenseAccounts: AccountOption[];
  /** Periode "YYYY-MM" yang sedang dilihat — default periode di form. */
  period: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(async () => {
      const result = await setBudgetAction(formData);
      if (result.ok) {
        setOpen(false);
        toast.success("Anggaran disimpan.");
      } else {
        toast.error(result.error ?? "Gagal.");
      }
    });
  }

  if (!isAdmin) return null; // admin-only: sembunyikan trigger utk member

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">Atur Anggaran</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Atur Anggaran</DialogTitle>
            <DialogDescription>
              Admin saja. Anggaran per akun beban untuk satu bulan; anggaran
              lama pada akun + periode yang sama diganti.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="budget-account">Akun beban</Label>
            <select
              id="budget-account"
              name="accountId"
              required
              aria-label="Akun beban"
              className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
            >
              <option value="">Pilih akun…</option>
              {expenseAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} — {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="budget-period">Periode (YYYY-MM)</Label>
              <Input
                id="budget-period"
                name="period"
                required
                pattern="\d{4}-\d{2}"
                defaultValue={period}
                className="font-mono"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="budget-amount">Jumlah anggaran (Rp)</Label>
              <Input
                id="budget-amount"
                name="amount"
                inputMode="numeric"
                required
                placeholder="10000000"
                className="tabular-nums"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              Batal
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Menyimpan..." : "Simpan"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
