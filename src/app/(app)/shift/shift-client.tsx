"use client";

import * as React from "react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus, Plus } from "lucide-react";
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
import { assignShiftAction, createShiftAction } from "./actions";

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
