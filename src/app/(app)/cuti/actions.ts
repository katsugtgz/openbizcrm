"use server";

import { redirect } from "next/navigation";
import { and, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  approvalRequests,
  employees,
  leaveRequests as leaveRequestsTable,
} from "@/db/schema";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { pgErrorParts } from "@/lib/db-errors";
import { isUuid } from "@/app/api/_lib/guards";
import { assertISODate } from "@/lib/accounting/engine";
import {
  getApprovalRequestByRowIdForUpdate,
  saveApprovalRequestTx,
} from "@/lib/approval/store";
import {
  approve as approveApproval,
  currentState,
  reject as rejectApproval,
} from "@/lib/approval";
import {
  createLeaveRequest,
  datesOverlap,
  inferType,
  computeDuration,
} from "@/lib/leave/service";
import {
  getOrCreateBalance,
  debitBalanceChecked,
  getEmployeeByUser,
} from "@/lib/leave/repo";
import { listMembers } from "@/lib/repos/member-repo";
import { recordAudit } from "@/lib/repos/audit-repo";
import { ValidationError, safeRedirectError } from "@/lib/safe-redirect-error";

async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  // WorkOS session IDs -> internal UUIDs before the org-scoped guards.
  const ids = await resolveSessionIds(user);
  if (!ids) throw new ValidationError("Tidak ada organisasi aktif.");
  return ids;
}

/**
 * Ajukan cuti/izin. Auto-detect izin/cuti dari tanggal (mid-year rule)
 * kecuali user paksa via `type`.
 */
export async function submitLeaveAction(formData: FormData): Promise<void> {
  const { userId, orgId } = await requireSession();
  await requireOrgRole(userId, orgId, "member");

  const startDate = String(formData.get("startDate") ?? "").trim();
  const endDate = String(formData.get("endDate") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim() || null;
  const typeRaw = String(formData.get("type") ?? "");
  const forcedType =
    typeRaw === "izin" || typeRaw === "cuti" ? typeRaw : undefined;

  try {
    if (!startDate || !endDate) {
      throw new ValidationError("Tanggal mulai dan selesai wajib diisi.");
    }
    assertISODate(startDate, "Tanggal mulai");
    assertISODate(endDate, "Tanggal selesai");

    const employee = await getEmployeeByUser(userId, orgId);
    if (!employee)
      throw new ValidationError("Profil karyawan tidak ditemukan.");

    const days = computeDuration(startDate, endDate);
    if (days <= 0) throw new ValidationError("Rentang tanggal tidak valid.");

    // Rantai approval: satu admin/owner org lain (bukan pemohon) — filter
    // per membership.role, bukan sekadar "anggota org manapun".
    const approver = (await listMembers(userId, orgId))
      .filter(
        (m) => hasRole(m.membership.role, "admin") && m.user.id !== userId,
      )
      .map((m) => m.user)[0];
    if (!approver) {
      throw new ValidationError("Tidak ada approver lain di organisasi ini.");
    }

    const requestId = `LV-${crypto.randomUUID()}`;
    const type = inferType({
      isPermission:
        forcedType === "izin"
          ? true
          : forcedType === "cuti"
            ? false
            : undefined,
      date: startDate,
    });

    const approval = createLeaveRequest({
      requestId,
      orgId,
      requesterId: userId,
      type,
      startDate,
      endDate,
      days,
      chain: [{ approverId: approver.id, label: approver.name ?? "Atasan" }],
    });

    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`leave:${orgId}:${employee.id}`}))`,
      );
      const existing = await tx
        .select({
          startDate: leaveRequestsTable.startDate,
          endDate: leaveRequestsTable.endDate,
          state: approvalRequests.state,
        })
        .from(leaveRequestsTable)
        .leftJoin(
          approvalRequests,
          and(
            eq(approvalRequests.id, leaveRequestsTable.approvalId),
            eq(approvalRequests.organizationId, orgId),
          ),
        )
        .where(
          and(
            eq(leaveRequestsTable.orgId, orgId),
            eq(leaveRequestsTable.employeeId, employee.id),
            lte(leaveRequestsTable.startDate, endDate),
            gte(leaveRequestsTable.endDate, startDate),
          ),
        );
      const overlaps = existing.some(
        (r) =>
          datesOverlap(r.startDate, r.endDate, startDate, endDate) &&
          (!r.state || currentState(r.state).status !== "rejected"),
      );
      if (overlaps) {
        throw new ValidationError(
          "Tanggal cuti/izin bertumpang tindih dengan pengajuan lain yang masih aktif atau sudah disetujui.",
        );
      }

      const { id: approvalId } = await saveApprovalRequestTx(
        tx,
        orgId,
        approval.approval,
      );
      try {
        await tx.insert(leaveRequestsTable).values({
          orgId,
          employeeId: employee.id,
          type,
          startDate,
          endDate,
          reason,
          approvalId,
          isActive: true,
        });
      } catch (err) {
        if (pgErrorParts(err).code === "23P01") {
          throw new ValidationError(
            "Tanggal cuti/izin bertumpang tindih dengan pengajuan lain yang masih aktif atau sudah disetujui.",
          );
        }
        throw err;
      }

      await recordAudit(
        {
          orgId,
          userId: userId,
          action: "leave.submit",
          entity: "leave_request",
          entityId: requestId,
          metadata: { type, startDate, endDate, days },
        },
        tx,
      );
    });
  } catch (error) {
    const message = safeRedirectError(error, "Pengajuan gagal disimpan.");
    redirect(`/cuti?error=${encodeURIComponent(message)}`);
  }
  redirect(`/cuti?ok=${encodeURIComponent("Pengajuan cuti/izin terkirim.")}`);
}

/**
 * Setujui atau tolak permintaan (approver saat ini di rantai).
 *
 * Atomik dalam satu transaksi: baris approval dikunci (FOR UPDATE) supaya
 * dua keputusan konkuren terserialisasi — yang kalah melihat status
 * terminal dan engine menolaknya, bukan menimpa + debit ganda.
 */
export async function actLeaveAction(formData: FormData): Promise<void> {
  const { userId, orgId } = await requireSession();

  const approvalRowId = String(formData.get("approvalId") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const note = String(formData.get("note") ?? "").trim() || undefined;
  try {
    // Bentuk UUID dicek dulu: nilai liar jadi "tidak valid", bukan error
    // cast uuid PG 22P02.
    if (
      !isUuid(approvalRowId) ||
      (decision !== "approve" && decision !== "reject")
    ) {
      throw new ValidationError("Keputusan tidak valid.");
    }

    await db.transaction(async (tx) => {
      // M26: Require active admin/owner role at approval time (blocks demoted ex-admins).
      await requireOrgRole(userId, orgId, "admin", tx);

      const approval = await getApprovalRequestByRowIdForUpdate(
        tx,
        orgId,
        approvalRowId,
      );
      // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- satu transaksi, satu koneksi: dua baca berurutan by design, paralel tanpa gain
      const [leave] = await tx
        .select({
          id: leaveRequestsTable.id,
          employeeId: leaveRequestsTable.employeeId,
          leaveType: leaveRequestsTable.type,
          startDate: leaveRequestsTable.startDate,
          endDate: leaveRequestsTable.endDate,
        })
        .from(leaveRequestsTable)
        .where(
          and(
            eq(leaveRequestsTable.approvalId, approvalRowId),
            eq(leaveRequestsTable.orgId, orgId),
          ),
        )
        .limit(1);

      // M36: Reject approvals belonging to other modules (loans, reimbursements, canteen).
      if (!leave) {
        throw new NotFoundError("Pengajuan cuti tidak ditemukan.");
      }

      // M25 defense-in-depth: block self-approval at decision time too.
      const [subjectEmp] = await tx
        .select({ userId: employees.userId })
        .from(employees)
        .where(
          and(eq(employees.id, leave.employeeId), eq(employees.orgId, orgId)),
        )
        .limit(1);
      if (subjectEmp?.userId && subjectEmp.userId === userId) {
        throw new ValidationError(
          "Karyawan tidak boleh menyetujui atau menolak pengajuannya sendiri.",
        );
      }

      const nextApproval =
        decision === "approve"
          ? approveApproval(approval.state, userId, note)
          : rejectApproval(approval.state, userId, note);

      await saveApprovalRequestTx(tx, orgId, nextApproval);

      // M12: Release the DB exclusion slot when the leave request is rejected.
      if (nextApproval.status === "rejected") {
        await tx
          .update(leaveRequestsTable)
          .set({ isActive: false })
          .where(
            and(
              eq(leaveRequestsTable.id, leave.id),
              eq(leaveRequestsTable.orgId, orgId),
            ),
          );
      }

      // Approved cuti/izin SAJA yang mendebit saldo (cubic pr10 cuti:216):
      // sakit/wfh tidak punya bucket saldo — versi lama salah mendebit
      // cutiRemaining untuk keduanya. Bersyarat (remaining >= days):
      // overdraft melempar, bukan clamp diam.
      if (
        nextApproval.status === "approved" &&
        leave?.employeeId &&
        leave?.startDate &&
        (leave.leaveType === "cuti" || leave.leaveType === "izin")
      ) {
        const year = Number(leave.startDate.slice(0, 4));
        const days = computeDuration(
          leave.startDate,
          leave.endDate ?? leave.startDate,
        );
        await getOrCreateBalance(userId, orgId, leave.employeeId, year, tx);
        await debitBalanceChecked(
          userId,
          orgId,
          leave.employeeId,
          year,
          leave.leaveType === "izin" ? "izinRemaining" : "cutiRemaining",
          days,
          tx,
        );
      }

      await recordAudit(
        {
          orgId,
          userId: userId,
          action: `leave.${decision}`,
          entity: "leave_request",
          entityId: approval.state.requestId,
          metadata: { note },
        },
        tx,
      );
    });
  } catch (error) {
    const message = safeRedirectError(error, "Keputusan gagal disimpan.");
    redirect(`/cuti?error=${encodeURIComponent(message)}`);
  }
  redirect(
    `/cuti?ok=${encodeURIComponent(decision === "approve" ? "Permintaan disetujui." : "Permintaan ditolak.")}`,
  );
}
