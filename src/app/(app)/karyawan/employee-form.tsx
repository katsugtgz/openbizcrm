"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { formatIDR, parseIDRInput } from "@/lib/money";
import { formatTaxStatus } from "@/lib/hrm/tax-status";
import type { Employee } from "@/lib/repos/hrm-repo";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";

const TAX_STATUSES = ["TK0", "TK1", "TK2", "TK3", "KI0", "KI1", "KI2", "KI3"];

function SubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending ? "Menyimpan…" : label}
    </Button>
  );
}

/**
 * Opsi tautan akun user (cubic pr10 payslip:73). Tautan lama ke user yang
 * sudah keluar org tetap ditawarkan agar tak terlepas diam-diam.
 */
function LinkedUserField({
  employee,
  members,
}: {
  employee?: Employee;
  members: { id: string; name: string | null; email: string }[];
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="linkedUserId">Akun User Tertaut</Label>
      <NativeSelect
        id="linkedUserId"
        name="linkedUserId"
        defaultValue={employee?.userId ?? ""}
      >
        <option value="">— Tanpa tautan —</option>
        {employee?.userId && !members.some((m) => m.id === employee.userId) && (
          <option value={employee.userId}>
            Tautan lama (user keluar org) — dipertahankan bila tak diubah
          </option>
        )}
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name ?? m.email} ({m.email})
          </option>
        ))}
      </NativeSelect>
      <p className="text-xs text-muted-foreground">
        Tautkan ke akun login karyawan agar ia bisa melihat slip gajinya
        sendiri.
      </p>
    </div>
  );
}

/**
 * Nilai gaji dari ketikan: digit saja. Parse gagal (mis. di atas
 * Number.MAX_SAFE_INTEGER) mengosongkan input, bukan mengirim angka tak aman.
 */
function parseSalaryInput(value: string): string {
  try {
    return String(parseIDRInput(value.replace(/\D/g, "") || "0"));
  } catch {
    return "";
  }
}

/**
 * Form create/edit karyawan. Gaji pakai parseIDRInput (digit saja).
 * members: opsi tautan akun user (cubic pr10 payslip:73).
 */
export function EmployeeForm({
  employee,
  members,
  action,
}: {
  employee?: Employee;
  members: { id: string; name: string | null; email: string }[];
  action: (formData: FormData) => void | Promise<void>;
}) {
  const [salary, setSalary] = useState(
    employee ? String(employee.baseSalary) : "",
  );
  const salaryDisplay = salary ? formatIDR(Number(salary)) : "";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {employee ? "Edit Karyawan" : "Karyawan Baru"}
        </CardTitle>
        <CardDescription>
          Gaji dalam rupiah bulat; saldo &amp; payroll memakai integer IDR.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          {employee && <input type="hidden" name="id" value={employee.id} />}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="employeeNo">No. Karyawan</Label>
              <Input
                id="employeeNo"
                name="employeeNo"
                required
                defaultValue={employee?.employeeNo}
                placeholder="EMP-001"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="name">Nama</Label>
              <Input
                id="name"
                name="name"
                required
                defaultValue={employee?.name}
                placeholder="Nama lengkap"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="status">Status</Label>
              <NativeSelect
                id="status"
                name="status"
                defaultValue={employee?.status ?? "active"}
              >
                <option value="active">Aktif</option>
                <option value="resigned">Resign</option>
                <option value="suspended">Ditangguhkan</option>
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="taxStatus">Status Pajak (TER)</Label>
              <NativeSelect
                id="taxStatus"
                name="taxStatus"
                defaultValue={employee?.taxStatus ?? "TK0"}
              >
                {TAX_STATUSES.map((t) => (
                  <option key={t} value={t}>
                    {formatTaxStatus(t)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="baseSalary">Gaji Pokok (Rp/bulan)</Label>
              <Input
                id="baseSalary"
                name="baseSalary"
                required
                inputMode="numeric"
                value={salary}
                onChange={(e) => setSalary(parseSalaryInput(e.target.value))}
              />
              {salaryDisplay && (
                <p className="text-xs text-muted-foreground">{salaryDisplay}</p>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="hireDate">Tanggal Masuk</Label>
              <Input
                id="hireDate"
                name="hireDate"
                type="date"
                defaultValue={employee?.hireDate ?? ""}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="bankName">Bank</Label>
              <Input
                id="bankName"
                name="bankName"
                defaultValue={employee?.bankName ?? ""}
                placeholder="BCA"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="bankAccount">No. Rekening</Label>
              <Input
                id="bankAccount"
                name="bankAccount"
                defaultValue={employee?.bankAccount ?? ""}
                placeholder="1234567890"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="phone">No. WhatsApp</Label>
              <Input
                id="phone"
                name="phone"
                type="tel"
                autoComplete="off"
                defaultValue={employee?.phone ?? ""}
                placeholder="081234567890"
              />
            </div>
            <div className="flex flex-col gap-2">
              {/* Checkbox: dikirim "on" bila dicentang, tidak dikirim bila kosong. */}
              <label
                htmlFor="waNotifyOptIn"
                className="flex items-center gap-2.5 text-sm font-medium text-foreground"
              >
                <Checkbox
                  id="waNotifyOptIn"
                  name="waNotifyOptIn"
                  defaultChecked={employee?.waNotifyOptIn ?? false}
                />
                Terima notifikasi WhatsApp
              </label>
              <p className="text-xs text-muted-foreground">
                Centang hanya dengan persetujuan karyawan. Pesan dikirim ke No.
                WhatsApp di atas.
              </p>
            </div>
            <LinkedUserField employee={employee} members={members} />
          </div>
          <div>
            <SubmitButton label={employee ? "Simpan" : "Tambah"} />
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
