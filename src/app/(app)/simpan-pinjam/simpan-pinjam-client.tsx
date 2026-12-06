"use client";

import * as React from "react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDownUp, Check, HandCoins } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import {
  actLoanAction,
  recordInstallmentAction,
  recordSavingAction,
  requestLoanAction,
} from "./actions";

export interface OptionItem {
  id: string;
  label: string;
  userId?: string | null;
}

export function SavingTransactionDialog({
  employees,
}: {
  employees: OptionItem[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      const res = await recordSavingAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal mencatat transaksi simpanan.");
        return;
      }
      form.reset();
      setOpen(false);
      toast.success("Transaksi simpanan berhasil dicatat.");
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={employees.length === 0}>
          <ArrowDownUp className="size-4" aria-hidden="true" />
          Catat Simpanan / Penarikan
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Catat Transaksi Simpanan</DialogTitle>
            <DialogDescription>
              Catat setoran baru atau penarikan saldo simpanan karyawan.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="sav-emp">Karyawan</Label>
            <NativeSelect
              id="sav-emp"
              name="employeeId"
              required
              defaultValue=""
            >
              <option value="" disabled>
                Pilih karyawan
              </option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="sav-kind">Jenis</Label>
              <NativeSelect
                id="sav-kind"
                name="kind"
                defaultValue="deposit"
                required
              >
                <option value="deposit">Setoran</option>
                <option value="withdrawal">Penarikan</option>
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sav-amount">Nominal (Rp)</Label>
              <Input
                id="sav-amount"
                name="amount"
                type="number"
                min={1}
                step={1}
                placeholder="500000"
                required
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sav-note">Keterangan (opsional)</Label>
            <Textarea
              id="sav-note"
              name="note"
              rows={2}
              maxLength={500}
              placeholder="cth. Simpanan wajib Desember"
            />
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
              {pending ? "Menyimpan…" : "Simpan Transaksi"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// L19: Guard safe integer bounds before calling formatIDR so oversized
// client input never throws MoneyError during render.
function computePreviewInstallment(principal: number, tenor: number): number {
  const validPrincipal =
    Number.isSafeInteger(principal) &&
    principal > 0 &&
    principal <= Number.MAX_SAFE_INTEGER;
  const validTenor = Number.isInteger(tenor) && tenor >= 1 && tenor <= 120;
  if (!validPrincipal || !validTenor || principal < tenor) return 0;
  const raw = Math.ceil(principal / tenor);
  return Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
}

// M25: Exclude the subject employee's userId from approver options.
function filterApproversForEmployee(
  approvers: OptionItem[],
  employees: OptionItem[],
  selectedEmployeeId: string,
): OptionItem[] {
  const targetUserId = selectedEmployeeId
    ? (employees.find((e) => e.id === selectedEmployeeId)?.userId ?? null)
    : null;
  return approvers.filter((a) => a.id !== targetUserId);
}

function LoanRequestFields({
  employees,
  isAdmin,
  selectedEmployeeId,
  onSelectEmployee,
  principal,
  onPrincipalChange,
  tenor,
  onTenorChange,
  previewInstallment,
  filteredApprovers,
  effectiveApproverId,
  onSelectApprover,
}: {
  employees: OptionItem[];
  isAdmin: boolean;
  selectedEmployeeId: string;
  onSelectEmployee: (id: string) => void;
  principal: number;
  onPrincipalChange: (val: number) => void;
  tenor: number;
  onTenorChange: (val: number) => void;
  previewInstallment: number;
  filteredApprovers: OptionItem[];
  effectiveApproverId: string;
  onSelectApprover: (id: string) => void;
}) {
  return (
    <>
      {isAdmin && employees.length > 0 && (
        <div className="space-y-1.5">
          <Label htmlFor="loan-emp">
            Karyawan (opsional — kosongkan untuk diri sendiri)
          </Label>
          <NativeSelect
            id="loan-emp"
            name="employeeId"
            value={selectedEmployeeId}
            onChange={(e) => onSelectEmployee(e.target.value)}
          >
            <option value="">Akun saya sendiri</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="loan-principal">Pokok Pinjaman (Rp)</Label>
          <Input
            id="loan-principal"
            name="principalAmount"
            type="number"
            min={1}
            max={Number.MAX_SAFE_INTEGER}
            step={1}
            value={principal}
            onChange={(e) => onPrincipalChange(Number(e.target.value) || 0)}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="loan-tenor">Tenor (bulan)</Label>
          <Input
            id="loan-tenor"
            name="installmentsTotal"
            type="number"
            min={1}
            max={120}
            step={1}
            value={tenor}
            onChange={(e) => onTenorChange(Number(e.target.value) || 1)}
            required
          />
        </div>
      </div>
      <div className="rounded-xl border border-border bg-muted/35 px-3.5 py-2.5 text-xs">
        <span className="text-muted-foreground">Estimasi cicilan/bulan: </span>
        <span className="font-semibold text-foreground tabular-nums">
          {previewInstallment > 0 ? formatIDR(previewInstallment) : "—"}
        </span>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="loan-approver">Penyetuju</Label>
        <NativeSelect
          id="loan-approver"
          name="approverId"
          required
          value={effectiveApproverId}
          onChange={(e) => onSelectApprover(e.target.value)}
        >
          {filteredApprovers.length === 0 ? (
            <option value="">Tidak ada approver</option>
          ) : (
            filteredApprovers.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))
          )}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="loan-purpose">Keperluan Pinjaman</Label>
        <Textarea
          id="loan-purpose"
          name="purpose"
          rows={2}
          maxLength={500}
          placeholder="cth. Keperluan pendidikan atau renovasi"
        />
      </div>
    </>
  );
}

export function RequestLoanDialog({
  approvers,
  employees,
  isAdmin,
}: {
  approvers: OptionItem[];
  employees: OptionItem[];
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [principal, setPrincipal] = useState(3_000_000);
  const [tenor, setTenor] = useState(6);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState("");
  const filteredApprovers = filterApproversForEmployee(
    approvers,
    employees,
    selectedEmployeeId,
  );
  const [approverId, setApproverId] = useState(filteredApprovers[0]?.id ?? "");
  const effectiveApproverId = filteredApprovers.some((a) => a.id === approverId)
    ? approverId
    : (filteredApprovers[0]?.id ?? "");
  const previewInstallment = computePreviewInstallment(principal, tenor);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      const res = await requestLoanAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal mengajukan pinjaman.");
        return;
      }
      form.reset();
      setSelectedEmployeeId("");
      setOpen(false);
      toast.success("Pengajuan pinjaman terkirim.");
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <HandCoins className="size-4" aria-hidden="true" />
          Ajukan Pinjaman
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Ajukan Pinjaman Karyawan</DialogTitle>
            <DialogDescription>
              Cicilan per bulan dihitung otomatis dari pokok pinjaman dibagi
              tenor (1–120 bulan).
            </DialogDescription>
          </DialogHeader>
          <LoanRequestFields
            employees={employees}
            isAdmin={isAdmin}
            selectedEmployeeId={selectedEmployeeId}
            onSelectEmployee={setSelectedEmployeeId}
            principal={principal}
            onPrincipalChange={setPrincipal}
            tenor={tenor}
            onTenorChange={setTenor}
            previewInstallment={previewInstallment}
            filteredApprovers={filteredApprovers}
            effectiveApproverId={effectiveApproverId}
            onSelectApprover={setApproverId}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              Batal
            </Button>
            <Button
              type="submit"
              disabled={pending || filteredApprovers.length === 0}
            >
              {pending ? "Mengirim…" : "Kirim Pengajuan"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function LoanRowActions({
  loanId,
  canApprove,
  canRecordInstallment,
}: {
  loanId: string;
  canApprove: boolean;
  canRecordInstallment: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function decide(decision: "approve" | "reject") {
    const fd = new FormData();
    fd.set("loanId", loanId);
    fd.set("decision", decision);
    startTransition(async () => {
      const res = await actLoanAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal memproses persetujuan.");
        return;
      }
      toast.success(
        decision === "approve"
          ? "Pinjaman disetujui dan berstatus aktif."
          : "Pengajuan pinjaman ditolak.",
      );
      router.refresh();
    });
  }

  function recordPay() {
    startTransition(async () => {
      const res = await recordInstallmentAction(loanId);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal mencatat cicilan.");
        return;
      }
      toast.success("Pembayaran cicilan tercatat.");
      router.refresh();
    });
  }

  if (!canApprove && !canRecordInstallment) {
    return <span className="text-muted-foreground">—</span>;
  }

  return (
    <div className="inline-flex flex-wrap justify-end gap-2">
      {canApprove && (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => decide("approve")}
          >
            Setujui
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={pending}
            onClick={() => decide("reject")}
          >
            Tolak
          </Button>
        </>
      )}
      {canRecordInstallment && (
        <Button type="button" size="sm" disabled={pending} onClick={recordPay}>
          <Check className="size-3.5" aria-hidden="true" />
          Catat Cicilan
        </Button>
      )}
    </div>
  );
}
