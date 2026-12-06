"use client";

import * as React from "react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Briefcase, Plus, UserCheck, UserPlus } from "lucide-react";
import { toast } from "sonner";
import type { CandidateStage } from "@/lib/hrm/recruitment-service";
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
  addCandidateAction,
  advanceCandidateAction,
  createJobPostingAction,
  onboardCandidateAction,
  toggleJobStatusAction,
} from "./actions";

export interface OptionItem {
  id: string;
  label: string;
}

export function CreateJobDialog({
  departments,
  branches,
}: {
  departments: OptionItem[];
  branches: OptionItem[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      const res = await createJobPostingAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal membuat lowongan.");
        return;
      }
      form.reset();
      setOpen(false);
      toast.success("Lowongan pekerjaan berhasil dibuat.");
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="size-4" aria-hidden="true" />
          Buat Lowongan
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Buat Lowongan Baru</DialogTitle>
            <DialogDescription>
              Publikasikan posisi terbuka untuk mulai menerima kandidat.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="job-title">Judul Posisi</Label>
            <Input
              id="job-title"
              name="title"
              placeholder="cth. Staf Akuntansi / Frontend Developer"
              maxLength={150}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="job-dept">Departemen (opsional)</Label>
              <NativeSelect id="job-dept" name="departmentId" defaultValue="">
                <option value="">Umum</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="job-branch">Cabang (opsional)</Label>
              <NativeSelect id="job-branch" name="branchId" defaultValue="">
                <option value="">Semua cabang</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="job-desc">Deskripsi / Kualifikasi</Label>
            <Textarea
              id="job-desc"
              name="description"
              rows={3}
              maxLength={2000}
              placeholder="Ringkasan tanggung jawab dan kualifikasi utama"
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
              <Briefcase className="size-4" aria-hidden="true" />
              {pending ? "Menyimpan…" : "Buka Lowongan"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function JobStatusToggleButton({
  jobId,
  status,
}: {
  jobId: string;
  status: "open" | "closed";
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const nextStatus = status === "open" ? "closed" : "open";

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() => {
        startTransition(async () => {
          const res = await toggleJobStatusAction(jobId, nextStatus);
          if (!res.ok) {
            toast.error(res.error ?? "Gagal mengubah status lowongan.");
            return;
          }
          toast.success(
            nextStatus === "closed"
              ? "Lowongan ditutup."
              : "Lowongan dibuka kembali.",
          );
          router.refresh();
        });
      }}
    >
      {status === "open" ? "Tutup Lowongan" : "Buka Kembali"}
    </Button>
  );
}

export function AddCandidateDialog({ openJobs }: { openJobs: OptionItem[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    startTransition(async () => {
      const res = await addCandidateAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal menambahkan kandidat.");
        return;
      }
      form.reset();
      setOpen(false);
      toast.success("Kandidat berhasil ditambahkan ke tahap Applied.");
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={openJobs.length === 0}>
          <UserPlus className="size-4" aria-hidden="true" />
          Tambah Kandidat
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Tambah Kandidat Pelamar</DialogTitle>
            <DialogDescription>
              Daftarkan kandidat ke salah satu lowongan yang masih dibuka.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="cand-job">Lowongan</Label>
            <NativeSelect
              id="cand-job"
              name="jobId"
              required
              defaultValue={openJobs[0]?.id ?? ""}
            >
              {openJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.label}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cand-name">Nama Lengkap</Label>
            <Input
              id="cand-name"
              name="name"
              placeholder="cth. Rina Wijaya"
              maxLength={120}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="cand-email">Email</Label>
              <Input
                id="cand-email"
                name="email"
                type="email"
                placeholder="rina@email.com"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cand-phone">No. HP / WA (opsional)</Label>
              <Input
                id="cand-phone"
                name="phone"
                placeholder="08123456789"
                maxLength={32}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cand-notes">Catatan / Sumber (opsional)</Label>
            <Textarea
              id="cand-notes"
              name="notes"
              rows={2}
              maxLength={1000}
              placeholder="Link portofolio atau ringkasan pengalaman"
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
              {pending ? "Menyimpan…" : "Simpan Kandidat"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const NEXT_STAGE_META: Partial<
  Record<CandidateStage, { target: CandidateStage; label: string }>
> = {
  applied: { target: "screening", label: "Ke Screening" },
  screening: { target: "interview", label: "Jadwalkan Wawancara" },
  interview: { target: "offer", label: "Beri Penawaran" },
};

function ScheduleInterviewDialog({
  candidateId,
  candidateName,
  label,
  open,
  pending,
  onOpenChange,
  onSchedule,
}: {
  candidateId: string;
  candidateName: string;
  label: string;
  open: boolean;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onSchedule: (interviewAt: string, onSuccess: () => void) => void;
}) {
  const [interviewAt, setInterviewAt] = useState("");

  function submitSchedule(fd: FormData) {
    if (pending) return;
    onSchedule(String(fd.get("interviewAt") ?? ""), () => setInterviewAt(""));
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setInterviewAt("");
        onOpenChange(nextOpen);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={pending}>
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form action={submitSchedule} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Jadwalkan Wawancara</DialogTitle>
            <DialogDescription>
              Tentukan jadwal wawancara untuk {candidateName}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`int-${candidateId}`}>Waktu Wawancara (WIB)</Label>
            <Input
              id={`int-${candidateId}`}
              name="interviewAt"
              type="datetime-local"
              value={interviewAt}
              onChange={(e) => setInterviewAt(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Batal
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Menyimpan…" : "Simpan Jadwal"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CandidatePipelineActions({
  candidateId,
  candidateName,
  stage,
}: {
  candidateId: string;
  candidateName: string;
  stage: CandidateStage;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [interviewOpen, setInterviewOpen] = useState(false);
  const [onboardOpen, setOnboardOpen] = useState(false);

  function moveStage(
    nextStage: CandidateStage,
    interviewAt?: string,
    onDone?: () => void,
  ) {
    const fd = new FormData();
    fd.set("candidateId", candidateId);
    fd.set("nextStage", nextStage);
    if (interviewAt) fd.set("interviewAt", interviewAt);
    startTransition(async () => {
      const res = await advanceCandidateAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal memindahkan tahap kandidat.");
        return;
      }
      setInterviewOpen(false);
      onDone?.();
      toast.success(`Tahap kandidat diperbarui ke ${nextStage}.`);
      router.refresh();
    });
  }

  function handleOnboard(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    fd.set("candidateId", candidateId);
    startTransition(async () => {
      const res = await onboardCandidateAction(fd);
      if (!res.ok) {
        toast.error(res.error ?? "Gagal onboard kandidat.");
        return;
      }
      setOnboardOpen(false);
      toast.success(
        `${candidateName} berhasil di-onboard sebagai karyawan aktif.`,
      );
      router.refresh();
    });
  }

  if (stage === "hired" || stage === "rejected") {
    return <span className="text-muted-foreground">—</span>;
  }

  const next = NEXT_STAGE_META[stage];

  return (
    <div className="inline-flex flex-wrap justify-end gap-2">
      {next && next.target === "interview" && (
        <ScheduleInterviewDialog
          candidateId={candidateId}
          candidateName={candidateName}
          label={next.label}
          open={interviewOpen}
          pending={pending}
          onOpenChange={setInterviewOpen}
          onSchedule={(value, reset) => moveStage("interview", value, reset)}
        />
      )}

      {next && next.target !== "interview" && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => moveStage(next.target)}
        >
          {next.label}
        </Button>
      )}

      {stage === "offer" && (
        <Dialog open={onboardOpen} onOpenChange={setOnboardOpen}>
          <DialogTrigger asChild>
            <Button type="button" size="sm" disabled={pending}>
              <UserCheck className="size-3.5" aria-hidden="true" />
              Onboard sebagai Karyawan
            </Button>
          </DialogTrigger>
          <DialogContent>
            <form onSubmit={handleOnboard} className="space-y-4">
              <DialogHeader>
                <DialogTitle>Onboard sebagai Karyawan</DialogTitle>
                <DialogDescription>
                  Buat data karyawan aktif untuk {candidateName} dan tandai
                  kandidat sebagai diterima.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-1.5">
                <Label htmlFor={`empno-${candidateId}`}>Nomor Karyawan</Label>
                <Input
                  id={`empno-${candidateId}`}
                  name="employeeNo"
                  placeholder="cth. EMP-010"
                  maxLength={40}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor={`sal-${candidateId}`}>Gaji Pokok (Rp)</Label>
                  <Input
                    id={`sal-${candidateId}`}
                    name="baseSalary"
                    type="number"
                    min={0}
                    step={1}
                    defaultValue={7000000}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`tax-${candidateId}`}>Status Pajak TER</Label>
                  <NativeSelect
                    id={`tax-${candidateId}`}
                    name="taxStatus"
                    defaultValue="TK0"
                  >
                    <option value="TK0">TK/0</option>
                    <option value="TK1">TK/1</option>
                    <option value="TK2">TK/2</option>
                    <option value="TK3">TK/3</option>
                    <option value="KI0">K/I/0</option>
                    <option value="KI1">K/I/1</option>
                    <option value="KI2">K/I/2</option>
                    <option value="KI3">K/I/3</option>
                  </NativeSelect>
                </div>
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setOnboardOpen(false)}
                >
                  Batal
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? "Memproses…" : "Konfirmasi Onboard"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      <Button
        type="button"
        size="sm"
        variant="destructive"
        disabled={pending}
        onClick={() => moveStage("rejected")}
      >
        Tolak
      </Button>
    </div>
  );
}
