"use client";

import * as React from "react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus, Pencil, Plus, Trash2 } from "lucide-react";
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
  assignShiftAction,
  createShiftAction,
  deleteShiftAssignmentAction,
  updateShiftAssignmentAction,
} from "./actions";

export interface ShiftOption {
  id: string;
  label: string;
}

export function CreateShiftDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      const res = await createShiftAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal menambah shift.");
        return;
      }
      form.reset();
      setOpen(false);
      toast.success("Shift kerja berhasil ditambahkan.");
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="size-4" aria-hidden="true" />
          Tambah Shift
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Buat Shift Kerja</DialogTitle>
            <DialogDescription>
              Definisikan jam masuk dan jam pulang shift (format 24 jam WIB).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="shift-name">Nama Shift</Label>
            <Input
              id="shift-name"
              name="name"
              placeholder="cth. Shift Pagi / Shift Malam"
              maxLength={100}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="shift-start">Jam Mulai</Label>
              <Input
                id="shift-start"
                name="startTime"
                type="time"
                defaultValue="08:00"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="shift-end">Jam Selesai</Label>
              <Input
                id="shift-end"
                name="endTime"
                type="time"
                defaultValue="17:00"
                required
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
              {pending ? "Menyimpan…" : "Simpan Shift"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AssignShiftForm({
  employees,
  shifts,
  branches,
  todayISO,
}: {
  employees: ShiftOption[];
  shifts: ShiftOption[];
  branches: ShiftOption[];
  todayISO: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      const res = await assignShiftAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal menetapkan shift.");
        return;
      }
      form.reset();
      toast.success("Penugasan shift berhasil disimpan.");
      router.refresh();
    });
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="assign-employee">Karyawan</Label>
        <NativeSelect
          id="assign-employee"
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
      <div className="space-y-1.5">
        <Label htmlFor="assign-shift">Shift</Label>
        <NativeSelect id="assign-shift" name="shiftId" required defaultValue="">
          <option value="" disabled>
            Pilih shift
          </option>
          {shifts.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="assign-branch">Cabang (opsional)</Label>
        <NativeSelect id="assign-branch" name="branchId" defaultValue="">
          <option value="">Semua / Mengikuti profil karyawan</option>
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="assign-date">Tanggal Efektif</Label>
        <Input
          id="assign-date"
          name="effectiveDate"
          type="date"
          defaultValue={todayISO}
          required
        />
      </div>
      <div className="sm:col-span-2">
        <Button
          type="submit"
          disabled={pending || shifts.length === 0 || employees.length === 0}
        >
          <CalendarPlus className="size-4" aria-hidden="true" />
          {pending ? "Menyimpan…" : "Tetapkan Shift"}
        </Button>
      </div>
    </form>
  );
}

export function ShiftAssignmentRowActions({
  assignmentId,
  employeeName,
  currentShiftId,
  currentBranchId,
  currentEffectiveDate,
  shifts,
  branches,
}: {
  assignmentId: string;
  employeeName: string;
  currentShiftId: string;
  currentBranchId: string | null;
  currentEffectiveDate: string;
  shifts: ShiftOption[];
  branches: ShiftOption[];
}) {
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function handleUpdate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    fd.set("assignmentId", assignmentId);
    startTransition(async () => {
      const res = await updateShiftAssignmentAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal memperbarui jadwal shift.");
        return;
      }
      setEditOpen(false);
      toast.success("Jadwal shift diperbarui.");
      router.refresh();
    });
  }

  function handleDelete() {
    startTransition(async () => {
      const res = await deleteShiftAssignmentAction(assignmentId);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal menghapus jadwal shift.");
        return;
      }
      toast.success("Jadwal shift dihapus.");
      router.refresh();
    });
  }

  return (
    <div className="inline-flex justify-end gap-1.5">
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            aria-label={`Ubah shift ${employeeName}`}
          >
            <Pencil className="size-3.5" aria-hidden="true" />
            Ubah
          </Button>
        </DialogTrigger>
        <DialogContent>
          <form onSubmit={handleUpdate} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Ubah Penugasan Shift</DialogTitle>
              <DialogDescription>
                Perbarui shift, cabang, atau tanggal efektif untuk{" "}
                {employeeName}.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor={`edit-shift-${assignmentId}`}>Shift</Label>
              <NativeSelect
                id={`edit-shift-${assignmentId}`}
                name="shiftId"
                defaultValue={currentShiftId}
                required
              >
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`edit-branch-${assignmentId}`}>
                Cabang (opsional)
              </Label>
              <NativeSelect
                id={`edit-branch-${assignmentId}`}
                name="branchId"
                defaultValue={currentBranchId ?? ""}
              >
                <option value="">Semua / Mengikuti profil karyawan</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`edit-date-${assignmentId}`}>
                Tanggal Efektif
              </Label>
              <Input
                id={`edit-date-${assignmentId}`}
                name="effectiveDate"
                type="date"
                defaultValue={currentEffectiveDate}
                required
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditOpen(false)}
              >
                Batal
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? "Menyimpan…" : "Simpan Perubahan"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Button
        type="button"
        size="sm"
        variant="destructive"
        disabled={pending}
        onClick={handleDelete}
        aria-label={`Hapus shift ${employeeName}`}
      >
        <Trash2 className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  );
}
