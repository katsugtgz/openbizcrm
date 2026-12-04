/**
 * Notifikasi WA HR (issue #21): presensi terlambat, slip gaji siap, dan
 * penalti dicatat. Dipanggil service attendance/payroll/penalty SETELAH
 * commit, best-effort: pemanggil membungkusnya try/catch.
 *
 * Empat syarat kirim (shouldSendWaNotify, murni): kill-switch org
 * (organizations.wa_notify_enabled), opt-in karyawan
 * (employees.wa_notify_opt_in), nomor valid, dan sesi connected. Satu saja
 * gagal => { enqueued: false, reason }: tanpa menulis whatsapp_outbox,
 * tanpa melempar. Kesalahan tak terduga (DB, sesi putus di antara baca dan
 * enqueue) tetap dilempar ke pemanggil.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  employees,
  organizations,
  whatsappSessions,
  type PenaltySeverity,
} from "@/db/schema";
import { PENALTY_SEVERITY_LABEL } from "@/lib/penalty/validate";
import {
  enqueueWhatsappBatch,
  enqueueWhatsappMessage,
  isValidPhone,
  normalizePhone,
} from "./service";

export type WaNotifySkipReason =
  | "org_disabled"
  | "employee_opt_out"
  | "missing_phone"
  | "invalid_phone"
  | "session_disconnected";

export type WaNotifyDecision =
  | { send: true; phone: string }
  | { send: false; reason: WaNotifySkipReason };

/** Keputusan kirim satu notifikasi — murni, tanpa DB. */
export function shouldSendWaNotify(input: {
  orgEnabled: boolean;
  employeeOptIn: boolean;
  phone: string | null;
  sessionConnected: boolean;
}): WaNotifyDecision {
  if (!input.orgEnabled) return { send: false, reason: "org_disabled" };
  if (!input.employeeOptIn) return { send: false, reason: "employee_opt_out" };
  const phone = input.phone?.trim() ?? "";
  if (!phone) return { send: false, reason: "missing_phone" };
  if (!isValidPhone(phone)) return { send: false, reason: "invalid_phone" };
  if (!input.sessionConnected) {
    return { send: false, reason: "session_disconnected" };
  }
  return { send: true, phone: normalizePhone(phone) };
}

export type HrNotifyEvent =
  | {
      kind: "attendance_late";
      employeeId: string;
      /** "YYYY-MM-DD" (WIB). */
      date: string;
      /** Dibawa dari check-in; pesan saat ini hanya memakai `date`. */
      checkInAt: Date;
    }
  | { kind: "payroll_posted"; employeeId: string; year: number; month: number }
  | {
      kind: "penalty_issued";
      employeeId: string;
      severity: PenaltySeverity;
      points: number;
      reason: string;
    };

export type WaNotifyResult =
  | { enqueued: true; outboxId: string }
  | { enqueued: false; reason: WaNotifySkipReason };

const MONTH_LABELS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

/** Bangun isi pesan notifikasi HR dari event — MURNI. */
export function formatHrNotifyMessage(
  event: HrNotifyEvent,
  employeeName: string,
  companyName?: string | null,
): string {
  const name = employeeName.trim();
  if (!name) {
    throw new Error("Nama karyawan wajib diisi.");
  }
  const company = companyName?.trim();
  const header = company ? `*${company}*\n` : "";
  switch (event.kind) {
    case "attendance_late": {
      const date = event.date.trim();
      if (!date) {
        throw new Error("Nama karyawan dan tanggal presensi wajib diisi.");
      }
      return `${header}Halo ${name}, presensi masuk Anda tanggal ${date} tercatat terlambat.`;
    }
    case "payroll_posted": {
      const monthLabel = MONTH_LABELS[event.month - 1];
      if (!monthLabel) {
        throw new Error("Bulan periode slip gaji tidak valid.");
      }
      return (
        `${header}Halo ${name}, slip gaji periode ` +
        `${monthLabel} ${event.year} sudah tersedia. Silakan cek aplikasi untuk detailnya.`
      );
    }
    case "penalty_issued": {
      const reason = event.reason.trim();
      if (!reason) {
        throw new Error("Nama karyawan dan alasan pelanggaran wajib diisi.");
      }
      return (
        `${header}Halo ${name}, ada catatan pelanggaran baru untuk Anda.\n` +
        `Tingkat: ${PENALTY_SEVERITY_LABEL[event.severity]}\n` +
        `Poin: ${event.points}\n` +
        `Alasan: ${reason}`
      );
    }
  }
}

/** Fakta satu org yang dipakai semua event dalam sebuah batch. */
interface OrgContext {
  companyName: string | null;
  orgEnabled: boolean;
  sessionConnected: boolean;
}

interface NotifyEmployee {
  id: string;
  name: string;
  phone: string | null;
  waNotifyOptIn: boolean;
}

async function loadContext(orgId: string): Promise<OrgContext> {
  // Dua baca bebas (tanpa tulis, tanpa lock): jalan bersamaan, bukan beruntun.
  const [[org], [session]] = await Promise.all([
    db
      .select({
        name: organizations.name,
        waNotifyEnabled: organizations.waNotifyEnabled,
      })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1),
    // Baca saja: sesi yang belum pernah dibuat tidak dibuat di sini.
    db
      .select({ status: whatsappSessions.status })
      .from(whatsappSessions)
      .where(eq(whatsappSessions.orgId, orgId))
      .limit(1),
  ]);
  return {
    companyName: org?.name ?? null,
    orgEnabled: org?.waNotifyEnabled ?? false,
    sessionConnected: session?.status === "connected",
  };
}

/**
 * Karyawan yang disebut event, lingkup org. Karyawan org lain (atau yang
 * sudah dihapus) tidak ikut kembali = tidak ada nomor untuk dikirimi.
 */
async function loadEmployees(
  orgId: string,
  employeeIds: string[],
): Promise<NotifyEmployee[]> {
  if (employeeIds.length === 0) return [];
  return db
    .select({
      id: employees.id,
      name: employees.name,
      phone: employees.phone,
      waNotifyOptIn: employees.waNotifyOptIn,
    })
    .from(employees)
    .where(and(inArray(employees.id, employeeIds), eq(employees.orgId, orgId)));
}

type PreparedEvent =
  | {
      ok: true;
      phone: string;
      message: string;
      kind: HrNotifyEvent["kind"];
    }
  | { ok: false; reason: WaNotifySkipReason };

function prepareEvent(
  ctx: OrgContext,
  event: HrNotifyEvent,
  employee: NotifyEmployee | undefined,
): PreparedEvent {
  if (!employee) return { ok: false, reason: "missing_phone" };

  const decision = shouldSendWaNotify({
    orgEnabled: ctx.orgEnabled,
    employeeOptIn: employee.waNotifyOptIn,
    phone: employee.phone,
    sessionConnected: ctx.sessionConnected,
  });
  if (!decision.send) return { ok: false, reason: decision.reason };

  return {
    ok: true,
    phone: decision.phone,
    message: formatHrNotifyMessage(event, employee.name, ctx.companyName),
    kind: event.kind,
  };
}

/**
 * Satu event. Baca org + sesi + karyawan, putuskan, lalu antrekan bila layak.
 */
export async function sendWaNotify(
  userId: string,
  orgId: string,
  event: HrNotifyEvent,
): Promise<WaNotifyResult> {
  // Konteks org dan karyawan dibaca bersamaan: keduanya baca bebas.
  const [ctx, [employee]] = await Promise.all([
    loadContext(orgId),
    loadEmployees(orgId, [event.employeeId]),
  ]);
  const prepared = prepareEvent(ctx, event, employee);
  if (!prepared.ok) return { enqueued: false, reason: prepared.reason };

  const row = await enqueueWhatsappMessage(userId, orgId, {
    phone: prepared.phone,
    message: prepared.message,
  });
  return { enqueued: true, outboxId: row.id };
}

/**
 * Beberapa event satu org (mis. seluruh payroll): org, sesi, dan seluruh
 * karyawan dibaca sekali (bersamaan). Item yang layak masuk SATU transaksi
 * enqueueWhatsappBatch (1 role check, 1 advisory lock, 1 multi-row INSERT,
 * 1 audit) dalam urutan events. Hasil sejajar dengan events.
 */
export async function sendWaNotifyBatch(
  userId: string,
  orgId: string,
  events: HrNotifyEvent[],
): Promise<WaNotifyResult[]> {
  if (events.length === 0) return [];
  const [ctx, staff] = await Promise.all([
    loadContext(orgId),
    loadEmployees(orgId, [
      ...new Set(events.map((event) => event.employeeId)),
    ]),
  ]);
  const byId = new Map(staff.map((employee) => [employee.id, employee]));
  const results = new Array<WaNotifyResult>(events.length);
  const pending: Array<{
    index: number;
    phone: string;
    message: string;
    kind: HrNotifyEvent["kind"];
  }> = [];

  for (const [index, event] of events.entries()) {
    const prepared = prepareEvent(ctx, event, byId.get(event.employeeId));
    if (!prepared.ok) {
      results[index] = { enqueued: false, reason: prepared.reason };
    } else {
      pending.push({
        index,
        phone: prepared.phone,
        message: prepared.message,
        kind: prepared.kind,
      });
    }
  }

  if (pending.length === 0) return results;

  const rows = await enqueueWhatsappBatch(
    userId,
    orgId,
    pending.map(({ phone, message }) => ({ phone, message })),
    {
      action: "whatsapp.hr_notify.batch",
      metadata: {
        enqueued: pending.length,
        skipped: events.length - pending.length,
        kinds: [...new Set(pending.map((p) => p.kind))],
      },
    },
  );
  rows.forEach((row, i) => {
    results[pending[i]!.index] = { enqueued: true, outboxId: row.id };
  });
  return results;
}
