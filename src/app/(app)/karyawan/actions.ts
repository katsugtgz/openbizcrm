"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { setOrgWaNotifyEnabled } from "@/lib/repos/org-repo";
import {
  createEmployee,
  updateEmployee,
  validateOptionalIsoDate,
  type EmployeeInput,
} from "@/lib/repos/hrm-repo";
import { ValidationError, safeRedirectError } from "@/lib/safe-redirect-error";

const TAX_STATUSES = [
  "TK0",
  "TK1",
  "TK2",
  "TK3",
  "KI0",
  "KI1",
  "KI2",
  "KI3",
] as const;

async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  // WorkOS session IDs -> internal UUIDs before the org-scoped guards.
  const ids = await resolveSessionIds(user);
  if (!ids) {
    // Null mencakup user tanpa org ATAU user belum terprovision — pesan
    // harus menutup kedua kasus.
    throw new Error(
      "Organisasi aktif tidak ditemukan atau akun belum terdaftar.",
    );
  }
  return ids;
}

function parseInput(formData: FormData): EmployeeInput {
  const baseSalaryRaw = String(formData.get("baseSalary") ?? "").replace(
    /[^\d]/g,
    "",
  );
  const statusRaw = String(formData.get("status") ?? "active");
  const taxRaw = String(formData.get("taxStatus") ?? "TK0");
  return {
    employeeNo: String(formData.get("employeeNo") ?? "").trim(),
    name: String(formData.get("name") ?? "").trim(),
    status:
      statusRaw === "resigned" || statusRaw === "suspended"
        ? statusRaw
        : "active",
    taxStatus: (TAX_STATUSES as readonly string[]).includes(taxRaw)
      ? (taxRaw as EmployeeInput["taxStatus"])
      : "TK0",
    baseSalary: baseSalaryRaw ? Number(baseSalaryRaw) : NaN,
    hireDate: String(formData.get("hireDate") ?? "").trim() || null,
    bankName: String(formData.get("bankName") ?? "").trim() || null,
    bankAccount: String(formData.get("bankAccount") ?? "").trim() || null,
    phone: String(formData.get("phone") ?? "").trim() || null,
    // Checkbox dikirim "on" bila dicentang dan tidak dikirim bila kosong.
    waNotifyOptIn: formData.get("waNotifyOptIn") === "on",
    // Select selalu mengirim nilai eksplisit ("" = tanpa tautan).
    linkedUserId: String(formData.get("linkedUserId") ?? "").trim() || null,
  };
}

function failBack(form: "new" | "edit", message: string, id?: string): never {
  const base = form === "new" ? "/karyawan/baru" : `/karyawan/${id}/edit`;
  redirect(`${base}?error=${encodeURIComponent(message)}`);
}

export async function createEmployeeAction(formData: FormData): Promise<void> {
  const { userId, orgId } = await requireSession();
  const input = parseInput(formData);
  try {
    if (!input.employeeNo)
      throw new ValidationError("Nomor karyawan wajib diisi.");
    if (!input.name) throw new ValidationError("Nama karyawan wajib diisi.");
    if (!Number.isInteger(input.baseSalary)) {
      throw new ValidationError("Gaji pokok harus angka rupiah bulat.");
    }
    // M47: Validate hireDate strictly (rejects PG "infinity", year 0000, invalid calendar dates).
    input.hireDate = validateOptionalIsoDate(input.hireDate, "Tanggal masuk");
    await createEmployee(userId, orgId, input);
  } catch (error) {
    failBack("new", safeRedirectError(error, "Gagal menyimpan karyawan."));
  }
  revalidatePath("/karyawan");
  redirect(
    `/karyawan?ok=${encodeURIComponent(`Karyawan ${input.name} ditambahkan.`)}`,
  );
}

export async function updateEmployeeAction(formData: FormData): Promise<void> {
  const { userId, orgId } = await requireSession();
  const id = String(formData.get("id") ?? "");
  const input = parseInput(formData);
  try {
    if (!id) throw new ValidationError("Karyawan tidak ditemukan.");
    if (!input.employeeNo)
      throw new ValidationError("Nomor karyawan wajib diisi.");
    if (!input.name) throw new ValidationError("Nama karyawan wajib diisi.");
    if (!Number.isInteger(input.baseSalary)) {
      throw new ValidationError("Gaji pokok harus angka rupiah bulat.");
    }
    // M47: Validate hireDate strictly (rejects PG "infinity", year 0000, invalid calendar dates).
    input.hireDate = validateOptionalIsoDate(input.hireDate, "Tanggal masuk");
    await updateEmployee(userId, orgId, id, input);
  } catch (error) {
    failBack("edit", safeRedirectError(error, "Gagal menyimpan karyawan."), id);
  }
  revalidatePath("/karyawan");
  redirect(
    `/karyawan?ok=${encodeURIComponent(`Data ${input.name} diperbarui.`)}`,
  );
}

/** Kill-switch notifikasi WA HR org-wide (admin ke atas). */
export async function toggleOrgWaNotifyAction(
  formData: FormData,
): Promise<void> {
  const { userId, orgId } = await requireSession();
  const enabled = formData.get("waNotifyEnabled") === "true";
  try {
    await setOrgWaNotifyEnabled(userId, orgId, enabled);
  } catch (error) {
    redirect(
      `/karyawan?error=${encodeURIComponent(safeRedirectError(error, "Gagal mengubah notifikasi WA HR."))}`,
    );
  }
  revalidatePath("/karyawan");
  redirect(
    `/karyawan?ok=${encodeURIComponent(`Notifikasi WA HR ${enabled ? "diaktifkan" : "dinonaktifkan"}.`)}`,
  );
}
