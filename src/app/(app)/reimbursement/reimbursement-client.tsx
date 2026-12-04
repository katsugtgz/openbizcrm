"use client";

import * as React from "react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Banknote, Plus } from "lucide-react";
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
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  actReimbursementAction,
  markReimbursementPaidAction,
  submitReimbursementAction,
} from "./actions";

export interface OptionItem {
  id: string;
  label: string;
  userId?: string | null;
}

export function SubmitReimbursementDialog({
  approvers,
  employees,
  isAdmin,
  todayISO,
}: {
  approvers: OptionItem[];
  employees: OptionItem[];
  isAdmin: boolean;
  todayISO: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [selectedEmployeeId, setSelectedEmployeeId] = useState("");
  const targetUserId = selectedEmployeeId
    ? (employees.find((e) => e.id === selectedEmployeeId)?.userId ?? null)
    : null;
  // M25: Exclude the subject employee's userId from approver options.
  const filteredApprovers = approvers.filter((a) => a.id !== targetUserId);
  const [approverId, setApproverId] = useState(filteredApprovers[0]?.id ?? "");
  const effectiveApproverId = filteredApprovers.some((a) => a.id === approverId)
    ? approverId
    : (filteredApprovers[0]?.id ?? "");

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      const res = await submitReimbursementAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal mengirim pengajuan.");
        return;
      }
      form.reset();
      setSelectedEmployeeId("");
      setOpen(false);
      toast.success("Pengajuan reimbursement/kas bon terkirim.");
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="size-4" aria-hidden="true" />
          Ajukan Klaim / Kas Bon
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Ajukan Reimbursement / Kas Bon</DialogTitle>
            <DialogDescription>
              Isi rincian pengeluaran atau kebutuhan kas bon (nominal bulat
              IDR).
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="reimb-kind">Jenis</Label>
              <NativeSelect
                id="reimb-kind"
                name="kind"
                defaultValue="reimbursement"
                required
              >
                <option value="reimbursement">Reimbursement</option>
                <option value="kasbon">Kas Bon</option>
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reimb-date">Tanggal</Label>
              <Input
                id="reimb-date"
                name="expenseDate"
                type="date"
                defaultValue={todayISO}
                required
              />
            </div>
          </div>
          {isAdmin && employees.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="reimb-emp">
                Karyawan (opsional — kosongkan untuk diri sendiri)
              </Label>
              <NativeSelect
                id="reimb-emp"
                name="employeeId"
                value={selectedEmployeeId}
                onChange={(e) => setSelectedEmployeeId(e.target.value)}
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
          <div className="space-y-1.5">
            <Label htmlFor="reimb-title">Judul / Keperluan</Label>
            <Input
              id="reimb-title"
              name="title"
              placeholder="cth. Tiket kereta dinas Bandung"
              maxLength={150}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="reimb-amount">Nominal (Rp)</Label>
              <Input
                id="reimb-amount"
                name="amount"
                type="number"
                min={1}
                step={1}
                placeholder="250000"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reimb-approver">Penyetuju</Label>
              <NativeSelect
                id="reimb-approver"
                name="approverId"
                required
                value={effectiveApproverId}
                onChange={(e) => setApproverId(e.target.value)}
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
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="reimb-notes">Catatan (opsional)</Label>
            <Textarea
              id="reimb-notes"
              name="notes"
              rows={2}
              maxLength={1000}
              placeholder="Nomor kwitansi atau detail tambahan"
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

export function ReimbursementRowActions({
  id,
  canApprove,
  canPay,
}: {
  id: string;
  canApprove: boolean;
  canPay: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function decide(decision: "approve" | "reject") {
    const fd = new FormData();
    fd.set("id", id);
    fd.set("decision", decision);
    startTransition(async () => {
      const res = await actReimbursementAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal memproses keputusan.");
        return;
      }
      toast.success(
        decision === "approve" ? "Klaim disetujui." : "Klaim ditolak.",
      );
      router.refresh();
    });
  }

  function markPaid() {
    startTransition(async () => {
      const res = await markReimbursementPaidAction(id);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal menandai pembayaran.");
        return;
      }
      toast.success("Klaim ditandai sudah dibayar.");
      router.refresh();
    });
  }

  if (!canApprove && !canPay) {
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
      {canPay && (
        <Button type="button" size="sm" disabled={pending} onClick={markPaid}>
          <Banknote className="size-3.5" aria-hidden="true" />
          Tandai Dibayar
        </Button>
      )}
    </div>
  );
}
