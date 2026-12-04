"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { issuePenaltyAction } from "./actions";

export interface PenaltyEmployeeOption {
  id: string;
  label: string;
}

/** Formulir catat penalti (admin+). Pola kirim: FormData + toast + refresh. */
export function IssuePenaltyForm({
  employees,
}: {
  employees: PenaltyEmployeeOption[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(async () => {
      const result = await issuePenaltyAction(fd);
      if (!result.ok) {
        toast.error(result.error ?? "Gagal mencatat penalti.");
        return;
      }
      e.currentTarget.reset();
      toast.success("Penalti dicatat.");
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
      <div className="grid gap-1.5">
        <Label htmlFor="penalty-employee">Karyawan</Label>
        <Select name="employeeId" required>
          <SelectTrigger id="penalty-employee" className="w-full">
            <SelectValue placeholder="Pilih karyawan" />
          </SelectTrigger>
          <SelectContent>
            {employees.map((emp) => (
              <SelectItem key={emp.id} value={emp.id}>
                {emp.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="penalty-severity">Tingkat</Label>
        <Select name="severity" defaultValue="ringan" required>
          <SelectTrigger id="penalty-severity" className="w-full">
            <SelectValue placeholder="Pilih tingkat" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ringan">Ringan</SelectItem>
            <SelectItem value="sedang">Sedang</SelectItem>
            <SelectItem value="berat">Berat</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="penalty-points">Poin (1–100)</Label>
        <Input
          id="penalty-points"
          name="points"
          type="number"
          min={1}
          max={100}
          step={1}
          defaultValue={5}
          required
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="penalty-reason">Alasan</Label>
        <Input
          id="penalty-reason"
          name="reason"
          placeholder="cth. Terlambat apel pagi"
          maxLength={500}
          required
        />
      </div>
      <div className="grid gap-1.5 sm:col-span-2">
        <Label htmlFor="penalty-note">Catatan (opsional)</Label>
        <Textarea
          id="penalty-note"
          name="note"
          placeholder="cth. Surat peringatan pertama"
          maxLength={1000}
          rows={2}
        />
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Mencatat…" : "Catat Penalti"}
        </Button>
      </div>
    </form>
  );
}
