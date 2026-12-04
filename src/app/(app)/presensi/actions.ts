"use server";

import { runAction } from "@/lib/action-gate";
import type { LatLng } from "@/lib/attendance/rules";
import { AttendanceError, checkIn, checkOut } from "@/lib/attendance/service";

export type PresensiResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

export async function checkInAction(
  gps: LatLng | null,
): Promise<PresensiResult> {
  return runAction({ scope: "presensi" }, async ({ userId, orgId }) => {
    // ponytail: SSID tak terbaca dari browser (Web API tidak mengeksposnya);
    // Wi-Fi match aktif saat klien PWA native mengirim ssid. Upgrade: argumen
    // kedua { ssid } dari wrapper native.
    const result = await checkIn({
      orgId,
      userId,
      now: new Date(),
      gps,
      ssid: null,
    });
    if (!result.result.ok) {
      throw new AttendanceError("NOT_ALLOWED", result.result.reason);
    }
    return {
      message: `Presensi masuk tercatat (${result.result.status}).`,
    };
  });
}

export async function checkOutAction(): Promise<PresensiResult> {
  return runAction({ scope: "presensi" }, async ({ userId, orgId }) => {
    const result = await checkOut({
      orgId,
      userId,
      now: new Date(),
    });
    return {
      message:
        result.overtimeMinutes > 0
          ? `Presensi keluar tercatat. Lembur: ${result.overtimeMinutes} menit.`
          : "Presensi keluar tercatat.",
    };
  });
}
