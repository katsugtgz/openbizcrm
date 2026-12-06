"use client";

import * as React from "react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, UtensilsCrossed } from "lucide-react";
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
import {
  actCanteenClaimAction,
  claimMealAction,
  createMenuAction,
  toggleMenuAction,
} from "./actions";

export interface OptionItem {
  id: string;
  label: string;
  userId?: string | null;
}

export function CreateMenuDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      const res = await createMenuAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal menambah menu.");
        return;
      }
      form.reset();
      setOpen(false);
      toast.success("Menu kantin ditambahkan.");
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="size-4" aria-hidden="true" />
          Tambah Menu
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Tambah Menu Kantin</DialogTitle>
            <DialogDescription>
              Isi nama hidangan dan harga per porsi (0 untuk jatah makan
              gratis).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="menu-name">Nama Menu</Label>
            <Input
              id="menu-name"
              name="name"
              placeholder="cth. Nasi Ayam Bakar + Lalapan"
              maxLength={120}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="menu-price">Harga (Rp)</Label>
            <Input
              id="menu-price"
              name="price"
              type="number"
              min={0}
              step={1}
              defaultValue={20000}
              required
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
              {pending ? "Menyimpan…" : "Simpan Menu"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function QuickClaimButton({
  menuId,
  menuName,
  todayISO,
  approverId,
  disabled,
}: {
  menuId: string;
  menuName: string;
  todayISO: string;
  approverId: string | null;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function handleClaim() {
    const fd = new FormData();
    fd.set("menuId", menuId);
    fd.set("claimDate", todayISO);
    if (approverId) fd.set("approverId", approverId);
    startTransition(async () => {
      const res = await claimMealAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal mengirim klaim makan.");
        return;
      }
      toast.success(`Klaim "${menuName}" terkirim.`);
      router.refresh();
    });
  }

  return (
    <Button
      type="button"
      size="sm"
      disabled={pending || disabled || !approverId}
      onClick={handleClaim}
    >
      <UtensilsCrossed className="size-3.5" aria-hidden="true" />
      {pending ? "Mengirim…" : "Klaim Makan"}
    </Button>
  );
}

export function MenuAvailabilityButton({
  menuId,
  isAvailable,
}: {
  menuId: string;
  isAvailable: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() => {
        startTransition(async () => {
          const res = await toggleMenuAction(menuId, !isAvailable);
          if (!res.ok) {
            toast.error(res.error ?? "Gagal mengubah status menu.");
            return;
          }
          toast.success(
            !isAvailable ? "Menu diaktifkan kembali." : "Menu dinonaktifkan.",
          );
          router.refresh();
        });
      }}
    >
      {isAvailable ? "Nonaktifkan" : "Aktifkan"}
    </Button>
  );
}

export function CustomClaimDialog({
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
      const res = await claimMealAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal mengirim klaim.");
        return;
      }
      form.reset();
      setSelectedEmployeeId("");
      setOpen(false);
      toast.success("Klaim makan berhasil dikirim.");
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          Klaim Makan Manual
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Klaim Makan Manual</DialogTitle>
            <DialogDescription>
              Ajukan klaim makan di luar menu kantin harian.
            </DialogDescription>
          </DialogHeader>
          {isAdmin && employees.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="claim-emp">Karyawan (opsional)</Label>
              <NativeSelect
                id="claim-emp"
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
            <Label htmlFor="claim-item">Nama Makanan / Paket</Label>
            <Input
              id="claim-item"
              name="itemName"
              placeholder="cth. Makan Siang Lembur"
              maxLength={120}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="claim-amount">Nominal (Rp)</Label>
              <Input
                id="claim-amount"
                name="amount"
                type="number"
                min={0}
                step={1}
                defaultValue={25000}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="claim-date">Tanggal</Label>
              <Input
                id="claim-date"
                name="claimDate"
                type="date"
                defaultValue={todayISO}
                required
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="claim-approver">Penyetuju</Label>
            <NativeSelect
              id="claim-approver"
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
              {pending ? "Mengirim…" : "Kirim Klaim"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CanteenApprovalButtons({ claimId }: { claimId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function decide(decision: "approve" | "reject") {
    const fd = new FormData();
    fd.set("claimId", claimId);
    fd.set("decision", decision);
    startTransition(async () => {
      const res = await actCanteenClaimAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal memproses klaim.");
        return;
      }
      toast.success(
        decision === "approve"
          ? "Klaim kantin disetujui."
          : "Klaim kantin ditolak.",
      );
      router.refresh();
    });
  }

  return (
    <div className="inline-flex gap-2">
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
    </div>
  );
}
