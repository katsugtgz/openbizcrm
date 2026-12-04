"use client";

import * as React from "react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { actRemoteAction, submitRemoteAction } from "./actions";

export interface OptionItem {
  id: string;
  label: string;
  userId?: string | null;
}

export function WfhRequestForm({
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
  const [pending, startTransition] = useTransition();
  const [mode, setMode] = useState<"wfh" | "wfa">("wfh");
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
      const res = await submitRemoteAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal mengirim pengajuan.");
        return;
      }
      form.reset();
      setMode("wfh");
      setSelectedEmployeeId("");
      toast.success("Pengajuan WFH/WFA terkirim.");
      router.refresh();
    });
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="wfh-mode">Mode Kerja</Label>
        <NativeSelect
          id="wfh-mode"
          name="mode"
          value={mode}
          onChange={(e) => setMode(e.target.value === "wfa" ? "wfa" : "wfh")}
          required
        >
          <option value="wfh">WFH — Kerja dari Rumah</option>
          <option value="wfa">WFA — Kerja dari Lokasi Lain</option>
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="wfh-approver">Penyetuju (Atasan/Admin)</Label>
        <NativeSelect
          id="wfh-approver"
          name="approverId"
          required
          value={effectiveApproverId}
          onChange={(e) => setApproverId(e.target.value)}
        >
          {filteredApprovers.length === 0 ? (
            <option value="">Tidak ada approver tersedia</option>
          ) : (
            filteredApprovers.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))
          )}
        </NativeSelect>
      </div>
      {isAdmin && employees.length > 0 && (
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="wfh-employee">
            Karyawan (opsional — kosongkan untuk diri sendiri)
          </Label>
          <NativeSelect
            id="wfh-employee"
            name="employeeId"
            value={selectedEmployeeId}
            onChange={(e) => setSelectedEmployeeId(e.target.value)}
          >
            <option value="">Akun saya sendiri</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="wfh-start">Tanggal Mulai</Label>
        <Input
          id="wfh-start"
          name="startDate"
          type="date"
          defaultValue={todayISO}
          required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="wfh-end">Tanggal Selesai</Label>
        <Input
          id="wfh-end"
          name="endDate"
          type="date"
          defaultValue={todayISO}
          required
        />
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor="wfh-location">
          {mode === "wfa"
            ? "Lokasi Kerja WFA (wajib)"
            : "Catatan Lokasi (opsional)"}
        </Label>
        <Input
          id="wfh-location"
          name="locationNote"
          placeholder={
            mode === "wfa"
              ? "cth. Bandung / Coworking Space Menteng"
              : "cth. Rumah Jakarta Selatan"
          }
          maxLength={160}
          required={mode === "wfa"}
        />
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor="wfh-reason">Alasan / Rencana Kerja</Label>
        <Textarea
          id="wfh-reason"
          name="reason"
          rows={2}
          maxLength={500}
          placeholder="cth. Fokus penyelesaian modul laporan kuartal"
        />
      </div>
      <div className="sm:col-span-2">
        <Button
          type="submit"
          disabled={pending || filteredApprovers.length === 0}
        >
          <Send className="size-4" aria-hidden="true" />
          {pending ? "Mengirim…" : "Ajukan WFH / WFA"}
        </Button>
      </div>
    </form>
  );
}

export function WfhApprovalButtons({ requestId }: { requestId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function decide(decision: "approve" | "reject") {
    const fd = new FormData();
    fd.set("requestId", requestId);
    fd.set("decision", decision);
    startTransition(async () => {
      const res = await actRemoteAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal memproses keputusan.");
        return;
      }
      toast.success(
        decision === "approve"
          ? "Pengajuan WFH/WFA disetujui."
          : "Pengajuan WFH/WFA ditolak.",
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
