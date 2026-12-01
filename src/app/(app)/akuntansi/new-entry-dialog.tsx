"use client";

import { useMemo, useRef, useState } from "react";
import { useTransition } from "react";
import { toast } from "sonner";
import { validateEntry } from "@/lib/accounting/engine";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { formatIDR } from "@/lib/money";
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
import { createJournalEntryAction } from "./actions";

interface AccountOption {
  id: string;
  code: string;
  name: string;
}

interface Line {
  /** Key React stabil (identitas baris, bukan indeks) — tidak dikirim ke server. */
  key: string;
  accountId: string;
  debit: string;
  credit: string;
}

const EMPTY: Omit<Line, "key"> = { accountId: "", debit: "", credit: "" };
const INITIAL_LINES: Line[] = ["0", "1"].map((key) => ({ key, ...EMPTY }));

/** Live totals via validateEntry (pure engine) — belum menyentuh DB. */
export function NewEntryDialog({
  accounts,
  defaultDate,
}: {
  accounts: AccountOption[];
  defaultDate: string;
}) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState(INITIAL_LINES);
  // Penghitung key baris baru; di ref agar aman saat Fast Refresh.
  const nextKey = useRef(INITIAL_LINES.length);
  const [pending, startTransition] = useTransition();
  // Tanggal dari server sampai dialog dibuka; setelah itu tanggal WIB saat
  // dibuka, seperti dialog faktur dan aset (halaman yang terbuka lewat tengah
  // malam tidak membawa tanggal kemarin).
  const entryDate = useOpenTimeValue(defaultDate, () =>
    jakartaDateISO(new Date()),
  );

  const numeric = useMemo(
    () =>
      lines.map((l) => ({
        accountCode: accounts.find((a) => a.id === l.accountId)?.code ?? "?",
        debit: l.debit ? Number(l.debit) : 0,
        credit: l.credit ? Number(l.credit) : 0,
      })),
    [lines, accounts],
  );
  const errors = useMemo(() => validateEntry(numeric), [numeric]);
  // Baris tanpa akun difilter server sebelum validasi — form harus menolaknya
  // sendiri, bukan menampilkan "Seimbang" (cubic pr8 new-entry:60).
  const missingAccount = lines.some((l) => !l.accountId);
  // Baris bernilai tidak valid (bukan integer aman, mis. "1.000." atau "10.5")
  // tidak ikut dijumlahkan: formatIDR melempar untuk non-integer, jadi total
  // tetap bisa ditampilkan selagi pengguna masih mengetik.
  const sumSide = (side: "debit" | "credit") =>
    numeric.reduce(
      (s, l) => (Number.isSafeInteger(l[side]) ? s + l[side] : s),
      0,
    );
  const totalDebit = sumSide("debit");
  const totalCredit = sumSide("credit");
  const balanced = !missingAccount && errors.length === 0;

  // Tutup tanpa simpan tidak boleh membawa baris lama; tanggal dan keterangan
  // sudah direset karena isi dialog dilepas saat tertutup. Selama penyimpanan
  // masih berjalan baris dipertahankan, supaya draf tetap ada kalau gagal.
  function handleOpenChange(next: boolean) {
    setOpen(next);
    entryDate.onOpen(next);
    if (!next && !pending) setLines(INITIAL_LINES);
  }

  function setLine(i: number, patch: Partial<Line>) {
    setLines((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    formData.set(
      "lines",
      JSON.stringify(
        lines.map((l) => ({
          accountId: l.accountId,
          debit: l.debit,
          credit: l.credit,
        })),
      ),
    );
    startTransition(async () => {
      const result = await createJournalEntryAction(formData);
      if (result.ok) {
        setOpen(false);
        setLines(INITIAL_LINES);
        toast.success("Entri jurnal draf dibuat. Posting untuk efek saldo.");
      } else {
        toast.error(result.error ?? "Gagal.");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button size="sm">Entri Baru</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Entri Jurnal Baru</DialogTitle>
            <DialogDescription>
              Debit harus sama dengan kredit; tersimpan sebagai draf.
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-3">
            <div className="flex-1 space-y-2">
              <Label htmlFor="entry-date">Tanggal</Label>
              <Input
                id="entry-date"
                name="date"
                type="date"
                required
                defaultValue={entryDate.value}
                aria-label="Tanggal entri (WIB)"
              />
            </div>
            <div className="flex-[2] space-y-2">
              <Label htmlFor="entry-desc">Keterangan</Label>
              <Input
                id="entry-desc"
                name="description"
                placeholder="Pembelian perlengkapan"
              />
            </div>
          </div>
          <div className="space-y-2">
            {lines.map((line, i) => (
              <div
                key={line.key}
                className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_1fr]"
              >
                <NativeSelect
                  value={line.accountId}
                  onChange={(e) => setLine(i, { accountId: e.target.value })}
                  aria-label={`Akun baris ${i + 1}`}
                  wrapperClassName="col-span-2 sm:col-span-1"
                  className="pl-2"
                >
                  <option value="">Pilih akun…</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} — {a.name}
                    </option>
                  ))}
                </NativeSelect>
                <Input
                  inputMode="numeric"
                  value={line.debit}
                  onChange={(e) =>
                    setLine(i, { debit: e.target.value, credit: "" })
                  }
                  placeholder="Debit"
                  aria-label={`Debit baris ${i + 1}`}
                  className="tabular-nums"
                />
                <Input
                  inputMode="numeric"
                  value={line.credit}
                  onChange={(e) =>
                    setLine(i, { credit: e.target.value, debit: "" })
                  }
                  placeholder="Kredit"
                  aria-label={`Kredit baris ${i + 1}`}
                  className="tabular-nums"
                />
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const line = { key: String(nextKey.current++), ...EMPTY };
                setLines((p) => [...p, line]);
              }}
            >
              + Baris
            </Button>
          </div>
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-border p-3 text-sm"
          >
            <p className="flex justify-between tabular-nums">
              <span>Total debit</span>
              <span>
                {Number.isSafeInteger(totalDebit) ? formatIDR(totalDebit) : "—"}
              </span>
            </p>
            <p className="flex justify-between tabular-nums">
              <span>Total kredit</span>
              <span>
                {Number.isSafeInteger(totalCredit)
                  ? formatIDR(totalCredit)
                  : "—"}
              </span>
            </p>
            <p
              className={
                balanced
                  ? "mt-1 text-xs text-muted-foreground"
                  : "mt-1 text-xs text-destructive"
              }
            >
              {lines.length < 2
                ? "Minimal 2 baris."
                : missingAccount
                  ? "Pilih akun untuk setiap baris."
                  : balanced
                    ? "Seimbang — siap disimpan."
                    : errors[0]}
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
            >
              Batal
            </Button>
            <Button type="submit" disabled={pending || !balanced}>
              {pending ? "Menyimpan..." : "Simpan Draf"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
