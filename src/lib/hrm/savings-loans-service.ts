import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  approvalRequests,
  employeeLoans,
  employeeSavings,
  employees,
  orgMemberships,
} from "@/db/schema";
import { assertSafeAmount } from "@/lib/money";
import {
  assertInternalId,
  hasRole,
  NotFoundError,
  OrgScopeError,
  requireOrgRole,
} from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  approve,
  createApproval,
  currentState,
  reject,
  type ApprovalRequest,
} from "@/lib/approval";
import {
  getApprovalRequestByRowIdForUpdate,
  saveApprovalRequestTx,
} from "@/lib/approval/store";
import { isUuid } from "@/app/api/_lib/guards";

// ---- Pure interfaces ----

export type SavingKind = "deposit" | "withdrawal";
export type LoanStatus = "pending" | "active" | "paid" | "rejected";

export function computeMonthlyInstallment(
  principal: number,
  installmentsTotal: number,
): number {
  assertSafeAmount(principal, "Pokok pinjaman");
  if (principal <= 0) {
    throw new ValidationError("Pokok pinjaman harus lebih dari Rp0.");
  }
  if (
    !Number.isInteger(installmentsTotal) ||
    installmentsTotal < 1 ||
    installmentsTotal > 120
  ) {
    throw new ValidationError("Tenor cicilan harus antara 1 sampai 120 bulan.");
  }
  return Math.ceil(principal / installmentsTotal);
}

export function assertWithdrawBalance(
  currentBalance: number,
  amount: number,
): void {
  assertSafeAmount(amount, "Nominal penarikan");
  if (amount <= 0) {
    throw new ValidationError("Nominal penarikan harus lebih dari Rp0.");
  }
  if (amount > currentBalance) {
    throw new ValidationError(
      "Saldo simpanan tidak mencukupi untuk penarikan.",
    );
  }
}

export function nextLoanStateAfterInstallment(
  paid: number,
  total: number,
): { installmentsPaid: number; status: "active" | "paid" } {
  if (!Number.isInteger(paid) || !Number.isInteger(total) || total < 1) {
    throw new ValidationError("Data tenor pinjaman tidak valid.");
  }
  if (paid >= total) {
    throw new ValidationError("Pinjaman ini sudah lunas.");
  }
  const installmentsPaid = paid + 1;
  return {
    installmentsPaid,
    status: installmentsPaid >= total ? "paid" : "active",
  };
}

export function computeSavingsBalance(
  entries: ReadonlyArray<{ kind: SavingKind; amount: number }>,
): number {
  let balance = 0;
  for (const e of entries) {
    balance += e.kind === "deposit" ? e.amount : -e.amount;
  }
  return balance;
}

// ---- DB-backed interfaces ----

export interface SavingEntryItem {
  id: string;
  orgId: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  kind: SavingKind;
  amount: number;
  note: string | null;
  recordedAt: Date;
  createdAt: Date;
}

export interface EmployeeSavingBalance {
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  balance: number;
}

export async function getSavingsSummary(
  userId: string,
  orgId: string,
  employeeId?: string,
): Promise<{
  totalBalance: number;
  totalDeposits: number;
  totalWithdrawals: number;
  entries: SavingEntryItem[];
  employeeBalances: EmployeeSavingBalance[];
}> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const isAdmin = hasRole(role, "admin");

  let filterEmployeeId = employeeId?.trim() || undefined;
  if (filterEmployeeId && !isUuid(filterEmployeeId)) {
    throw new ValidationError("ID karyawan tidak valid.");
  }

  if (!isAdmin) {
    const [own] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    if (!own) {
      return {
        totalBalance: 0,
        totalDeposits: 0,
        totalWithdrawals: 0,
        entries: [],
        employeeBalances: [],
      };
    }
    filterEmployeeId = own.id;
  }

  const conds = [eq(employeeSavings.orgId, orgId)];
  if (filterEmployeeId) {
    conds.push(eq(employeeSavings.employeeId, filterEmployeeId));
  }

  const rows = await db
    .select({
      id: employeeSavings.id,
      orgId: employeeSavings.orgId,
      employeeId: employeeSavings.employeeId,
      employeeName: employees.name,
      employeeNo: employees.employeeNo,
      kind: employeeSavings.kind,
      amount: employeeSavings.amount,
      note: employeeSavings.note,
      recordedAt: employeeSavings.recordedAt,
      createdAt: employeeSavings.createdAt,
    })
    .from(employeeSavings)
    .innerJoin(
      employees,
      and(
        eq(employees.id, employeeSavings.employeeId),
        eq(employees.orgId, orgId),
      ),
    )
    .where(and(...conds))
    .orderBy(desc(employeeSavings.recordedAt), desc(employeeSavings.createdAt));

  let totalDeposits = 0;
  let totalWithdrawals = 0;
  const byEmp = new Map<string, EmployeeSavingBalance>();

  for (const r of rows) {
    if (r.kind === "deposit") {
      totalDeposits += r.amount;
    } else {
      totalWithdrawals += r.amount;
    }
    const existing = byEmp.get(r.employeeId) ?? {
      employeeId: r.employeeId,
      employeeName: r.employeeName,
      employeeNo: r.employeeNo,
      balance: 0,
    };
    existing.balance += r.kind === "deposit" ? r.amount : -r.amount;
    byEmp.set(r.employeeId, existing);
  }

  return {
    totalBalance: totalDeposits - totalWithdrawals,
    totalDeposits,
    totalWithdrawals,
    entries: rows,
    employeeBalances: [...byEmp.values()].sort((a, b) =>
      a.employeeName.localeCompare(b.employeeName),
    ),
  };
}

export async function recordSaving(
  actorId: string,
  orgId: string,
  input: {
    employeeId: string;
    kind: SavingKind;
    amount: number;
    note?: string | null;
  },
) {
  await requireOrgRole(actorId, orgId, "admin");
  if (!isUuid(input.employeeId)) {
    throw new ValidationError("ID karyawan tidak valid.");
  }
  if (input.kind !== "deposit" && input.kind !== "withdrawal") {
    throw new ValidationError("Jenis transaksi harus Setoran atau Penarikan.");
  }
  assertSafeAmount(input.amount, "Nominal transaksi");
  if (input.amount <= 0) {
    throw new ValidationError("Nominal transaksi harus lebih dari Rp0.");
  }
  const note = input.note?.trim() || null;
  if (note && note.length > 500) {
    throw new ValidationError("Catatan maksimal 500 karakter.");
  }

  return db.transaction(async (tx) => {
    // Lock parent employee row so concurrent withdrawals cannot race past balance.
    const [emp] = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(
        and(eq(employees.id, input.employeeId), eq(employees.orgId, orgId)),
      )
      .limit(1)
      .for("update");
    if (!emp) {
      throw new NotFoundError("Karyawan tidak ditemukan di organisasi ini.");
    }

    const ledger = await tx
      .select({ kind: employeeSavings.kind, amount: employeeSavings.amount })
      .from(employeeSavings)
      .where(
        and(
          eq(employeeSavings.orgId, orgId),
          eq(employeeSavings.employeeId, input.employeeId),
        ),
      );
    const currentBalance = computeSavingsBalance(ledger);

    if (input.kind === "withdrawal") {
      assertWithdrawBalance(currentBalance, input.amount);
    }

    const [entry] = await tx
      .insert(employeeSavings)
      .values({
        orgId,
        employeeId: input.employeeId,
        kind: input.kind,
        amount: input.amount,
        note,
      })
      .returning();

    const balanceAfter =
      input.kind === "deposit"
        ? currentBalance + input.amount
        : currentBalance - input.amount;

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: `hrm.savings.${input.kind}`,
        entity: "employee_saving",
        entityId: entry.id,
        metadata: {
          employeeId: input.employeeId,
          amount: input.amount,
          balanceAfter,
        },
      },
      tx,
    );

    return { entry, balanceAfter };
  });
}

export interface LoanItem {
  id: string;
  orgId: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  principalAmount: number;
  installmentsTotal: number;
  installmentsPaid: number;
  monthlyInstallment: number;
  purpose: string | null;
  approvalId: string | null;
  status: LoanStatus;
  currentApproverId: string | null;
  createdAt: Date;
}

export async function listLoans(
  userId: string,
  orgId: string,
): Promise<LoanItem[]> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const isAdmin = hasRole(role, "admin");

  let ownEmployeeId: string | null = null;
  if (!isAdmin) {
    const [own] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    ownEmployeeId = own?.id ?? null;
  }

  const rows = await db
    .select({
      loan: employeeLoans,
      employeeName: employees.name,
      employeeNo: employees.employeeNo,
      state: approvalRequests.state,
    })
    .from(employeeLoans)
    .innerJoin(
      employees,
      and(
        eq(employees.id, employeeLoans.employeeId),
        eq(employees.orgId, orgId),
      ),
    )
    .leftJoin(
      approvalRequests,
      and(
        eq(approvalRequests.id, employeeLoans.approvalId),
        eq(approvalRequests.organizationId, orgId),
      ),
    )
    .where(eq(employeeLoans.orgId, orgId))
    .orderBy(desc(employeeLoans.createdAt));

  const items: LoanItem[] = [];
  for (const r of rows) {
    const cs: ApprovalRequest["status"] | null = r.state
      ? currentState(r.state).status
      : null;
    const currentApproverId = r.state
      ? currentState(r.state).currentApproverId
      : null;
    void cs;
    if (
      !isAdmin &&
      r.loan.employeeId !== ownEmployeeId &&
      currentApproverId !== userId
    ) {
      continue;
    }
    items.push({
      id: r.loan.id,
      orgId: r.loan.orgId,
      employeeId: r.loan.employeeId,
      employeeName: r.employeeName,
      employeeNo: r.employeeNo,
      principalAmount: r.loan.principalAmount,
      installmentsTotal: r.loan.installmentsTotal,
      installmentsPaid: r.loan.installmentsPaid,
      monthlyInstallment: r.loan.monthlyInstallment,
      purpose: r.loan.purpose,
      approvalId: r.loan.approvalId,
      status: r.loan.status,
      currentApproverId,
      createdAt: r.loan.createdAt,
    });
  }
  return items;
}

export async function requestLoan(
  userId: string,
  orgId: string,
  input: {
    employeeId?: string;
    principalAmount: number;
    installmentsTotal: number;
    purpose?: string | null;
    approverId: string;
  },
) {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const monthlyInstallment = computeMonthlyInstallment(
    input.principalAmount,
    input.installmentsTotal,
  );
  const purpose = input.purpose?.trim() || null;
  if (purpose && purpose.length > 500) {
    throw new ValidationError("Tujuan pinjaman maksimal 500 karakter.");
  }

  if (!isUuid(input.approverId)) {
    throw new ValidationError("ID approver tidak valid.");
  }
  if (input.approverId === userId) {
    throw new ValidationError("Pemohon tidak boleh menjadi approver sendiri.");
  }

  const [approverMembership] = await db
    .select({ role: orgMemberships.role })
    .from(orgMemberships)
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.userId, input.approverId),
      ),
    )
    .limit(1);
  if (!approverMembership || !hasRole(approverMembership.role, "admin")) {
    throw new ValidationError("Approver harus admin atau owner organisasi.");
  }

  let employeeId = input.employeeId?.trim();
  if (employeeId) {
    if (!isUuid(employeeId)) {
      throw new ValidationError("ID karyawan tidak valid.");
    }
    const [emp] = await db
      .select({ id: employees.id, userId: employees.userId })
      .from(employees)
      .where(and(eq(employees.id, employeeId), eq(employees.orgId, orgId)))
      .limit(1);
    if (!emp) {
      throw new NotFoundError("Karyawan tidak ditemukan di organisasi ini.");
    }
    if (!hasRole(role, "admin") && emp.userId !== userId) {
      throw new OrgScopeError(
        "INSUFFICIENT_ROLE",
        "Tidak dapat mengajukan pinjaman untuk karyawan lain.",
      );
    }
  } else {
    const [own] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    if (!own) {
      throw new ValidationError(
        "Profil karyawan Anda belum tertaut pada akun ini.",
      );
    }
    employeeId = own.id;
  }

  return db.transaction(async (tx) => {
    const requestId = `loan-${crypto.randomUUID()}`;
    const approvalReq = createApproval({
      requestId,
      requestedBy: userId,
      chain: [{ approverId: input.approverId }],
    });
    const savedApproval = await saveApprovalRequestTx(tx, orgId, approvalReq);

    const [loan] = await tx
      .insert(employeeLoans)
      .values({
        orgId,
        employeeId,
        principalAmount: input.principalAmount,
        installmentsTotal: input.installmentsTotal,
        installmentsPaid: 0,
        monthlyInstallment,
        purpose,
        approvalId: savedApproval.id,
        status: "pending",
      })
      .returning();

    await recordAudit(
      {
        orgId,
        userId,
        action: "hrm.loan.request",
        entity: "employee_loan",
        entityId: loan.id,
        metadata: {
          principalAmount: input.principalAmount,
          installmentsTotal: input.installmentsTotal,
          monthlyInstallment,
        },
      },
      tx,
    );

    return { loan, approvalRequestId: approvalReq.requestId };
  });
}

export async function actLoanApproval(
  actorId: string,
  orgId: string,
  loanId: string,
  action: "approve" | "reject",
  note?: string,
): Promise<{ status: LoanStatus; loanId: string }> {
  await requireOrgRole(actorId, orgId, "member");
  if (!isUuid(loanId)) {
    throw new ValidationError("ID pinjaman tidak valid.");
  }

  return db.transaction(async (tx) => {
    const [loan] = await tx
      .select()
      .from(employeeLoans)
      .where(and(eq(employeeLoans.id, loanId), eq(employeeLoans.orgId, orgId)))
      .limit(1)
      .for("update");

    if (!loan || !loan.approvalId) {
      throw new NotFoundError("Pengajuan pinjaman tidak ditemukan.");
    }

    const { state: stored } = await getApprovalRequestByRowIdForUpdate(
      tx,
      orgId,
      loan.approvalId,
    );
    const next =
      action === "approve"
        ? approve(stored, actorId, note)
        : reject(stored, actorId, note);
    await saveApprovalRequestTx(tx, orgId, next);
    const cs = currentState(next);

    let nextLoanStatus: LoanStatus = loan.status;
    if (cs.status === "approved") nextLoanStatus = "active";
    if (cs.status === "rejected") nextLoanStatus = "rejected";

    if (nextLoanStatus !== loan.status) {
      await tx
        .update(employeeLoans)
        .set({ status: nextLoanStatus })
        .where(
          and(eq(employeeLoans.id, loanId), eq(employeeLoans.orgId, orgId)),
        );
    }

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: `hrm.loan.${action}`,
        entity: "employee_loan",
        entityId: loan.id,
        metadata: { approvalStatus: cs.status, loanStatus: nextLoanStatus },
      },
      tx,
    );

    return { status: nextLoanStatus, loanId: loan.id };
  });
}

export async function recordLoanInstallment(
  actorId: string,
  orgId: string,
  loanId: string,
) {
  await requireOrgRole(actorId, orgId, "admin");
  if (!isUuid(loanId)) {
    throw new ValidationError("ID pinjaman tidak valid.");
  }

  return db.transaction(async (tx) => {
    const [loan] = await tx
      .select()
      .from(employeeLoans)
      .where(and(eq(employeeLoans.id, loanId), eq(employeeLoans.orgId, orgId)))
      .limit(1)
      .for("update");

    if (!loan) {
      throw new NotFoundError("Pinjaman tidak ditemukan.");
    }
    if (loan.status !== "active") {
      throw new ValidationError(
        "Hanya pinjaman berstatus aktif yang dapat dicatat cicilannya.",
      );
    }

    const next = nextLoanStateAfterInstallment(
      loan.installmentsPaid,
      loan.installmentsTotal,
    );

    const [updated] = await tx
      .update(employeeLoans)
      .set({
        installmentsPaid: next.installmentsPaid,
        status: next.status,
      })
      .where(and(eq(employeeLoans.id, loanId), eq(employeeLoans.orgId, orgId)))
      .returning();

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: "hrm.loan.installment",
        entity: "employee_loan",
        entityId: loan.id,
        metadata: {
          installmentsPaid: next.installmentsPaid,
          installmentsTotal: loan.installmentsTotal,
          status: next.status,
        },
      },
      tx,
    );

    return updated;
  });
}

export interface ActiveLoanInstallmentSummary {
  loanId: string;
  employeeId: string;
  monthlyInstallment: number;
  installmentsPaid: number;
  installmentsTotal: number;
  remainingInstallments: number;
}

/**
 * Active loan installments per org for payroll deduction integration (M5).
 */
export async function listActiveLoanInstallmentsForOrg(
  orgId: string,
): Promise<ActiveLoanInstallmentSummary[]> {
  assertInternalId("orgId", orgId);
  const rows = await db
    .select({
      loanId: employeeLoans.id,
      employeeId: employeeLoans.employeeId,
      monthlyInstallment: employeeLoans.monthlyInstallment,
      installmentsPaid: employeeLoans.installmentsPaid,
      installmentsTotal: employeeLoans.installmentsTotal,
    })
    .from(employeeLoans)
    .where(
      and(eq(employeeLoans.orgId, orgId), eq(employeeLoans.status, "active")),
    );

  return rows.map((r) => ({
    ...r,
    remainingInstallments: Math.max(
      0,
      r.installmentsTotal - r.installmentsPaid,
    ),
  }));
}
