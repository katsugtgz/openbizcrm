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
import {
  isValidPhone,
  normalizePhone,
  notifyLateAttendance,
  notifyPayslipReady,
  notifyPenaltyIssued,
} from "./notify";

export type WaNotifySkipReason =
  | "org_disabled"
  | "employee_opt_out"
  | "missing_phone"
  | "invalid_phone"
  | "session_disconnected";

export type WaNotifyDecision =
  { send: true; phone: string } | { send: false; reason: WaNotifySkipReason };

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
      penaltyId?: string;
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

async function sendOne(
  userId: string,
  orgId: string,
  ctx: OrgContext,
  event: HrNotifyEvent,
  employee: NotifyEmployee | undefined,
): Promise<WaNotifyResult> {
  if (!employee) return { enqueued: false, reason: "missing_phone" };

  const decision = shouldSendWaNotify({
    orgEnabled: ctx.orgEnabled,
    employeeOptIn: employee.waNotifyOptIn,
    phone: employee.phone,
    sessionConnected: ctx.sessionConnected,
  });
  if (!decision.send) return { enqueued: false, reason: decision.reason };

  const target = {
    phone: decision.phone,
    employeeName: employee.name,
    companyName: ctx.companyName ?? undefined,
  };
  switch (event.kind) {
    case "attendance_late":
      return toResult(
        await notifyLateAttendance(userId, orgId, {
          ...target,
          date: event.date,
          dedupeKey: `late:${event.date}:${event.employeeId}`,
        }),
      );
    case "payroll_posted":
      return toResult(
        await notifyPayslipReady(userId, orgId, {
          ...target,
          periodLabel: `${MONTH_LABELS[event.month - 1]} ${event.year}`,
          dedupeKey: `payslip:${event.year}-${event.month}:${event.employeeId}`,
        }),
      );
    case "penalty_issued":
      return toResult(
        await notifyPenaltyIssued(userId, orgId, {
          ...target,
          severity: event.severity,
          points: event.points,
          reason: event.reason,
          // M20: Require unique penaltyId per penalty event (falling back to a
          // fresh UUID if omitted by a legacy caller) so repeat penalties with
          // similar reason/points are never permanently dropped by dedupe.
          dedupeKey: `penalty:${event.penaltyId ?? crypto.randomUUID()}`,
        }),
      );
  }
}

function toResult(row: { id: string }): WaNotifyResult {
  return { enqueued: true, outboxId: row.id };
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
  return sendOne(userId, orgId, ctx, event, employee);
}

/**
 * Beberapa event satu org (mis. seluruh payroll): org, sesi, dan seluruh
 * karyawan dibaca sekali (bersamaan). Pengantrean berurutan, bukan paralel
 * — outbox dikuras FIFO menurut createdAt, jadi paralel mengacak urutan
 * kirim. Hasil sejajar dengan events.
 *
 * ponytail: event yang melempar menghentikan sisa batch (pemanggil hanya
 * mencatat warning). Isolasi per-event saat satu baris karyawan bermasalah
 * pernah terbukti memotong notifikasi karyawan lain.
 */
export async function sendWaNotifyBatch(
  userId: string,
  orgId: string,
  events: HrNotifyEvent[],
): Promise<WaNotifyResult[]> {
  const [ctx, staff] = await Promise.all([
    loadContext(orgId),
    loadEmployees(
      orgId,
      events.map((event) => event.employeeId),
    ),
  ]);
  const byId = new Map(staff.map((employee) => [employee.id, employee]));
  const results: WaNotifyResult[] = [];
  for (const event of events) {
    results.push(
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- notifikasi masuk antrean WA satu per satu (FIFO); hasil mengikuti urutan event
      await sendOne(userId, orgId, ctx, event, byId.get(event.employeeId)),
    );
  }
  return results;
}
