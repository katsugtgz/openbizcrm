import { and, desc, eq, isNull, sql } from "drizzle-orm";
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
import { approve, createApproval, currentState, reject } from "@/lib/approval";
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
  // M32: Reject sub-Rp1/month loans (principal < tenor) that would overcharge up to 120x.
  if (principal < installmentsTotal) {
    throw new ValidationError(
      "Pokok pinjaman harus minimal sama dengan jumlah tenor cicilan.",
    );
  }
  return Math.ceil(principal / installmentsTotal);
}

/**
 * M32: Exact remaining principal using BigInt arithmetic so flat ceiling
 * installments never overcharge past the principal.
 */
export function computeRemainingLoanPrincipal(
  principalAmount: number,
  monthlyInstallment: number,
  installmentsPaid: number,
): number {
  const paidSoFar = BigInt(monthlyInstallment) * BigInt(installmentsPaid);
  const principal = BigInt(principalAmount);
  if (paidSoFar >= principal) return 0;
  return Number(principal - paidSoFar);
}

/**
 * M32: Clamped amount due for the next installment so cumulative payments
 * equal principalAmount to the exact rupiah.
 */
export function computeNextLoanInstallment(
  principalAmount: number,
  monthlyInstallment: number,
  installmentsPaid: number,
  installmentsTotal: number,
): number {
  if (installmentsPaid >= installmentsTotal) return 0;
  const remaining = computeRemainingLoanPrincipal(
    principalAmount,
    monthlyInstallment,
    installmentsPaid,
  );
  if (remaining <= 0) return 0;
  if (installmentsPaid + 1 >= installmentsTotal) {
    return remaining;
  }
  return Math.min(monthlyInstallment, remaining);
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
  principalAmount?: number,
  monthlyInstallment?: number,
): { installmentsPaid: number; status: "active" | "paid"; dueAmount?: number } {
  if (!Number.isInteger(paid) || !Number.isInteger(total) || total < 1) {
    throw new ValidationError("Data tenor pinjaman tidak valid.");
  }
  if (paid >= total) {
    throw new ValidationError("Pinjaman ini sudah lunas.");
  }
  if (principalAmount !== undefined && monthlyInstallment !== undefined) {
    const remainingBefore = computeRemainingLoanPrincipal(
      principalAmount,
      monthlyInstallment,
      paid,
    );
    if (remainingBefore <= 0) {
      throw new ValidationError("Pinjaman ini sudah lunas.");
    }
    const dueAmount = computeNextLoanInstallment(
      principalAmount,
      monthlyInstallment,
      paid,
      total,
    );
    const remainingAfter = Math.max(0, remainingBefore - dueAmount);
    const installmentsPaid = paid + 1;
    return {
      installmentsPaid,
      status:
        installmentsPaid >= total || remainingAfter === 0 ? "paid" : "active",
      dueAmount,
    };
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
  let balance = 0n;
  for (const e of entries) {
    balance += e.kind === "deposit" ? BigInt(e.amount) : -BigInt(e.amount);
  }
  return Number(balance);
}

export function computeSavingsBalanceBigInt(
  entries: ReadonlyArray<{ kind: SavingKind; amount: number }>,
): bigint {
  let balance = 0n;
  for (const e of entries) {
    balance += e.kind === "deposit" ? BigInt(e.amount) : -BigInt(e.amount);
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

  let totalDeposits = 0n;
  let totalWithdrawals = 0n;
  const byEmp = new Map<
    string,
    {
      employeeId: string;
      employeeName: string;
      employeeNo: string;
      balance: bigint;
    }
  >();

  for (const r of rows) {
    const amt = BigInt(r.amount);
    if (r.kind === "deposit") {
      totalDeposits += amt;
    } else {
      totalWithdrawals += amt;
    }
    const existing = byEmp.get(r.employeeId) ?? {
      employeeId: r.employeeId,
      employeeName: r.employeeName,
      employeeNo: r.employeeNo,
      balance: 0n,
    };
    existing.balance += r.kind === "deposit" ? amt : -amt;
    byEmp.set(r.employeeId, existing);
  }

  return {
    totalBalance: Number(totalDeposits - totalWithdrawals),
    totalDeposits: Number(totalDeposits),
    totalWithdrawals: Number(totalWithdrawals),
    entries: rows,
    employeeBalances: [...byEmp.values()]
      .map((b) => ({ ...b, balance: Number(b.balance) }))
      .sort((a, b) => a.employeeName.localeCompare(b.employeeName)),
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
    // M33: Serialize org-wide deposits so concurrent deposits for different
    // employees cannot race past Number.MAX_SAFE_INTEGER.
    if (input.kind === "deposit") {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`savings:${orgId}`}))`,
      );
    }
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
    const currentBalanceBig = computeSavingsBalanceBigInt(ledger);
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);

    if (input.kind === "withdrawal") {
      assertWithdrawBalance(Number(currentBalanceBig), input.amount);
    } else {
      // M33: Prevent cumulative balance or org-wide deposit total from exceeding
      // Number.MAX_SAFE_INTEGER (which corrupts precision and crashes formatIDR).
      if (currentBalanceBig + BigInt(input.amount) > maxSafe) {
        throw new ValidationError(
          "Saldo simpanan karyawan melebihi batas maksimum yang didukung.",
        );
      }
      const [orgDepositRow] = await tx
        .select({
          total: sql<string>`COALESCE(SUM(${employeeSavings.amount}), 0)::text`,
        })
        .from(employeeSavings)
        .where(
          and(
            eq(employeeSavings.orgId, orgId),
            eq(employeeSavings.kind, "deposit"),
          ),
        );
      const orgDeposits = BigInt(orgDepositRow?.total ?? "0");
      if (orgDeposits + BigInt(input.amount) > maxSafe) {
        throw new ValidationError(
          "Akumulasi total simpanan organisasi melebihi batas maksimum yang didukung.",
        );
      }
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

    const balanceAfter = Number(
      input.kind === "deposit"
        ? currentBalanceBig + BigInt(input.amount)
        : currentBalanceBig - BigInt(input.amount),
    );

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
  opts?: { limit?: number },
): Promise<LoanItem[]> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const isAdmin = hasRole(role, "admin");
  const limit = Math.min(Math.max(opts?.limit ?? 300, 1), 1000);

  let ownEmployeeId: string | null = null;
  if (!isAdmin) {
    const [own] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    ownEmployeeId = own?.id ?? null;
    // M26 & M28: Non-admins only view their own loans; push into SQL WHERE before LIMIT.
    if (!ownEmployeeId) return [];
  }

  const conds = [eq(employeeLoans.orgId, orgId)];
  if (!isAdmin && ownEmployeeId) {
    conds.push(eq(employeeLoans.employeeId, ownEmployeeId));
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
    .where(and(...conds))
    .orderBy(desc(employeeLoans.createdAt))
    .limit(limit);

  const items: LoanItem[] = [];
  for (const r of rows) {
    const currentApproverId = r.state
      ? currentState(r.state).currentApproverId
      : null;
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
        isNull(orgMemberships.revokedAt),
      ),
    )
    .limit(1);
  if (!approverMembership || !hasRole(approverMembership.role, "admin")) {
    throw new ValidationError("Approver harus admin atau owner organisasi.");
  }

  let employeeId = input.employeeId?.trim();
  let targetEmpUserId: string | null = null;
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
    targetEmpUserId = emp.userId;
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
    targetEmpUserId = userId;
  }

  // M25: Segregation of duties — subject employee cannot approve their own loan.
  if (targetEmpUserId && input.approverId === targetEmpUserId) {
    throw new ValidationError(
      "Karyawan yang diajukan tidak boleh menjadi approver untuk pinjamannya sendiri.",
    );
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
  if (!isUuid(loanId)) {
    throw new ValidationError("ID pinjaman tidak valid.");
  }

  return db.transaction(async (tx) => {
    // M26: Require active admin/owner role at approval time (blocks demoted ex-admins).
    await requireOrgRole(actorId, orgId, "admin", tx);

    const [loan] = await tx
      .select()
      .from(employeeLoans)
      .where(and(eq(employeeLoans.id, loanId), eq(employeeLoans.orgId, orgId)))
      .limit(1)
      .for("update");

    if (!loan || !loan.approvalId) {
      throw new NotFoundError("Pengajuan pinjaman tidak ditemukan.");
    }

    // M25 defense-in-depth: block self-approval at decision time too.
    const [subjectEmp] = await tx
      .select({ userId: employees.userId })
      .from(employees)
      .where(and(eq(employees.id, loan.employeeId), eq(employees.orgId, orgId)))
      .limit(1);
    if (subjectEmp?.userId && subjectEmp.userId === actorId) {
      throw new ValidationError(
        "Karyawan tidak boleh menyetujui atau menolak pinjamannya sendiri.",
      );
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
      loan.principalAmount,
      loan.monthlyInstallment,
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
          amountPaid: next.dueAmount ?? loan.monthlyInstallment,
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
  principalAmount?: number;
  /** Raw scheduled monthly installment stored on employee_loans. */
  baseMonthlyInstallment?: number;
  /** Exact clamped installment amount due this period (<= remaining principal). */
  monthlyInstallment: number;
  installmentsPaid: number;
  installmentsTotal: number;
  remainingInstallments: number;
}

/**
 * Active loan installments per org for payroll deduction integration (M5 + M32).
 * `monthlyInstallment` is clamped to the exact remaining principal due on the
 * next installment so non-divisible loans never overcharge.
 */
export async function listActiveLoanInstallmentsForOrg(
  orgId: string,
): Promise<ActiveLoanInstallmentSummary[]> {
  assertInternalId("orgId", orgId);
  const rows = await db
    .select({
      loanId: employeeLoans.id,
      employeeId: employeeLoans.employeeId,
      principalAmount: employeeLoans.principalAmount,
      monthlyInstallment: employeeLoans.monthlyInstallment,
      installmentsPaid: employeeLoans.installmentsPaid,
      installmentsTotal: employeeLoans.installmentsTotal,
    })
    .from(employeeLoans)
    .where(
      and(eq(employeeLoans.orgId, orgId), eq(employeeLoans.status, "active")),
    )
    .orderBy(employeeLoans.id);

  return rows
    .map((r) => ({
      loanId: r.loanId,
      employeeId: r.employeeId,
      principalAmount: r.principalAmount,
      baseMonthlyInstallment: r.monthlyInstallment,
      monthlyInstallment: computeNextLoanInstallment(
        r.principalAmount,
        r.monthlyInstallment,
        r.installmentsPaid,
        r.installmentsTotal,
      ),
      installmentsPaid: r.installmentsPaid,
      installmentsTotal: r.installmentsTotal,
      remainingInstallments: Math.max(
        0,
        r.installmentsTotal - r.installmentsPaid,
      ),
    }))
    .filter((r) => r.monthlyInstallment > 0);
}
