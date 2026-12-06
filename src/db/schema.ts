import {
  check,
  foreignKey,
  pgTable,
  pgEnum,
  uuid,
  bigint,
  boolean,
  text,
  timestamp,
  integer,
  date,
  jsonb,
  unique,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { ApprovalRequest } from "@/lib/approval";
import type { Payslip as PayslipBreakdown } from "@/lib/payroll/engine";

export const roleEnum = pgEnum("role", ["owner", "admin", "member"]);

/** tasks.source: dibuat manual atau digenerate harian dari template. */
export const taskSourceEnum = pgEnum("task_source", ["manual", "daily"]);

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  // WorkOS "org_…" id — the auth boundary maps AuthKit session organizationId
  // to the internal row (src/lib/auth/ids.ts). Nullable: fake/dev orgs have
  // no WorkOS counterpart.
  workosOrgId: text("workos_org_id").unique(),
  // Kill-switch org-wide untuk notifikasi WA HR (src/lib/whatsapp/hr-notify.ts).
  waNotifyEnabled: boolean("wa_notify_enabled").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const branches = pgTable(
  "branches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    address: text("address"),
  },
  // Branch names are unique per organization — seed's idempotency check reads
  // this constraint instead of racing a select-then-insert (cubic P2 seed:33).
  // The (org_id, name) unique index also backs org-scoped branch lists
  // (filter org_id, order name — cubic P2 0000:13); no separate index needed.
  (t) => [
    unique("branches_org_name_unique").on(t.orgId, t.name),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("branches_id_org_key").on(t.id, t.orgId),
  ],
);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  workosUserId: text("workos_user_id").unique(),
  // Email resolves identity (getUserByEmail); duplicates would let an
  // arbitrary account be picked (cubic P2 user-repo:27).
  email: text("email").notNull().unique(),
  name: text("name"),
  avatarUrl: text("avatar_url"),
  // SET NULL: deleting an org clears stale current-org selections instead of
  // rejecting the delete (cubic P2 0000:51).
  currentOrgId: uuid("current_org_id").references(() => organizations.id, {
    onDelete: "set null",
  }),
  // User-only provisioning marker (cubic P1 ids:128): true when the user row
  // was provisioned from a session WITHOUT a WorkOS org id, so a later
  // session that carries one retries org provisioning instead of being
  // permanently gated by the missing membership.
  needsOrg: boolean("needs_org").default(false).notNull(),
});

export const orgInvitationStatusEnum = pgEnum("org_invitation_status", [
  "pending",
  "accepted",
  "revoked",
]);

export const orgMemberships = pgTable(
  "org_memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull().default("member"),
    /** Soft-revocation timestamp: non-null denies all org access while preserving FK integrity for 360 reviews. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    unique("org_memberships_org_user_unique").on(table.orgId, table.userId),
  ],
);

export const orgInvitations = pgTable(
  "org_invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: roleEnum("role").notNull().default("member"),
    invitedBy: uuid("invited_by").references(() => users.id, {
      onDelete: "set null",
    }),
    token: uuid("token").defaultRandom().notNull().unique(),
    status: orgInvitationStatusEnum("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("org_invitations_org_email_pending_unique")
      .on(t.orgId, sql`lower(${t.email})`)
      .where(sql`status = 'pending'`),
    index("org_invitations_lower_email_status_idx").on(
      sql`lower(${t.email})`,
      t.status,
    ),
  ],
);

export type OrgInvitation = typeof orgInvitations.$inferSelect;

// ---------------------------------------------------------------------------
// HRM
// ---------------------------------------------------------------------------

export const employeeStatusEnum = pgEnum("employee_status", [
  "active",
  "resigned",
  "suspended",
]);

export const taxStatusEnum = pgEnum("tax_status", [
  "TK0",
  "TK1",
  "TK2",
  "TK3",
  "KI0",
  "KI1",
  "KI2",
  "KI3",
]);

export const attendanceMethodEnum = pgEnum("attendance_method", [
  "gps",
  "wifi",
  "manual",
]);

export const attendanceStatusEnum = pgEnum("attendance_status", [
  "ontime",
  "late",
  "absent",
  "leave",
  "wfh",
  "wfa",
]);

export const leaveTypeEnum = pgEnum("leave_type", [
  "cuti",
  "izin",
  "sakit",
  "wfh",
  "wfa",
]);

export const departments = pgTable(
  "departments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  // Parent key for tenant-aware composite FKs (bughunt data-tenant).
  (t) => [unique("departments_id_org_key").on(t.id, t.orgId)],
);

export const positions = pgTable(
  "positions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  // Parent key for tenant-aware composite FKs (bughunt data-tenant).
  (t) => [unique("positions_id_org_key").on(t.id, t.orgId)],
);

export const employees = pgTable(
  "employees",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id"),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    departmentId: uuid("department_id"),
    positionId: uuid("position_id"),
    employeeNo: text("employee_no").notNull(),
    name: text("name").notNull(),
    status: employeeStatusEnum("status").notNull().default("active"),
    taxStatus: taxStatusEnum("tax_status").notNull().default("TK0"),
    /** Gaji pokok bulanan, rupiah integer (assertSafeAmount). */
    // bigint: validation allows up to MAX_SAFE_INTEGER; int4 overflows past
    // Rp2,1 miliar incl. THR (bughunt data-tenant).
    baseSalary: bigint("base_salary", { mode: "number" }).notNull(),
    /** Data rekening untuk export transfer bank (opsional). */
    bankName: text("bank_name"),
    bankAccount: text("bank_account"),
    /** Nomor WhatsApp karyawan, format bebas (dinormalisasi saat kirim). */
    phone: text("phone"),
    // Opt-in notifikasi WA HR: false sampai karyawan menyetujui.
    waNotifyOptIn: boolean("wa_notify_opt_in").notNull().default(false),
    hireDate: date("hire_date"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("employees_id_org_key").on(t.id, t.orgId),
    unique("employees_org_no_unique").on(t.orgId, t.employeeNo),
    uniqueIndex("employees_org_no_lower_unique").on(
      t.orgId,
      sql`lower(${t.employeeNo})`,
    ),
    // Satu user = satu karyawan per org (NULL bebas ganda di PG) — target
    // link slip gaji (cubic pr10 payslip:73).
    unique("employees_org_user_unique").on(t.orgId, t.userId),
    check(
      "employees_base_salary_check",
      sql`base_salary >= 0 AND base_salary <= 9007199254740991`,
    ),
    foreignKey({
      name: "employees_branch_org_fk",
      columns: [t.branchId, t.orgId],
      foreignColumns: [branches.id, branches.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "employees_department_org_fk",
      columns: [t.departmentId, t.orgId],
      foreignColumns: [departments.id, departments.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "employees_position_org_fk",
      columns: [t.positionId, t.orgId],
      foreignColumns: [positions.id, positions.orgId],
    }).onDelete("restrict"),
  ],
);

/** employee_penalties.severity: bobot pelanggaran (SPEC #25). */
export const penaltySeverityEnum = pgEnum("penalty_severity", [
  "ringan",
  "sedang",
  "berat",
]);

/**
 * Poin penalti karyawan (SPEC #25, HRM P1): catatan pelanggaran kebijakan
 * per karyawan. Karyawan melihat miliknya sendiri; admin+ mencatat baru.
 */
export const employeePenalties = pgTable(
  "employee_penalties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    severity: penaltySeverityEnum("severity").notNull().default("ringan"),
    /** Poin 1..100 (check): akumulasi dipakai HR untuk eskalasi sanksi. */
    points: integer("points").notNull(),
    /** Alasan pelanggaran, ditulis HR saat mencatat. */
    reason: text("reason").notNull(),
    note: text("note"),
    issuedBy: uuid("issued_by").references(() => users.id, {
      onDelete: "set null",
    }),
    issuedAt: timestamp("issued_at").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    check(
      "employee_penalties_points_check",
      sql`points >= 1 AND points <= 100`,
    ),
    // Penalti harus satu org dengan karyawannya (pola attendances).
    foreignKey({
      name: "employee_penalties_employee_org_fk",
      columns: [t.employeeId, t.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("cascade"),
    index("employee_penalties_org_employee_idx").on(t.orgId, t.employeeId),
  ],
);

export type EmployeePenalty = typeof employeePenalties.$inferSelect;
export type PenaltySeverity = (typeof penaltySeverityEnum.enumValues)[number];

export const shifts = pgTable(
  "shifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** "HH:MM" lokal, mis. "09:00". */
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
  },
  (t) => [unique("shifts_id_org_key").on(t.id, t.orgId)],
);

export const employeeShifts = pgTable(
  "employee_shifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    branchId: uuid("branch_id"),
    effectiveDate: date("effective_date").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    unique("employee_shifts_org_emp_date_unique").on(
      t.orgId,
      t.employeeId,
      t.effectiveDate,
    ),
    index("employee_shifts_org_emp_idx").on(
      t.orgId,
      t.employeeId,
      t.effectiveDate,
    ),
    foreignKey({
      name: "employee_shifts_employee_org_fk",
      columns: [t.employeeId, t.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("cascade"),
    foreignKey({
      name: "employee_shifts_shift_org_fk",
      columns: [t.shiftId, t.orgId],
      foreignColumns: [shifts.id, shifts.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_shifts_branch_org_fk",
      columns: [t.branchId, t.orgId],
      foreignColumns: [branches.id, branches.orgId],
    }).onDelete("restrict"),
  ],
);

export const fieldVisits = pgTable(
  "field_visits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    clientName: text("client_name").notNull(),
    locationLabel: text("location_label").notNull(),
    latitude: text("latitude"),
    longitude: text("longitude"),
    visitedAt: timestamp("visited_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("field_visits_org_visited_idx").on(t.orgId, t.visitedAt),
    foreignKey({
      name: "field_visits_employee_org_fk",
      columns: [t.employeeId, t.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("cascade"),
  ],
);

export const reimbursementKindEnum = pgEnum("reimbursement_kind", [
  "reimbursement",
  "kasbon",
]);

export const reimbursements = pgTable(
  "reimbursements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    kind: reimbursementKindEnum("kind").notNull().default("reimbursement"),
    title: text("title").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    expenseDate: date("expense_date").notNull(),
    notes: text("notes"),
    approvalId: uuid("approval_id"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("reimbursements_org_created_idx").on(t.orgId, t.createdAt),
    check(
      "reimbursements_amount_check",
      sql`amount > 0 AND amount <= 9007199254740991`,
    ),
    foreignKey({
      name: "reimbursements_approval_org_fk",
      columns: [t.approvalId, t.orgId],
      foreignColumns: [approvalRequests.id, approvalRequests.organizationId],
    }).onDelete("restrict"),
    foreignKey({
      name: "reimbursements_employee_org_fk",
      columns: [t.employeeId, t.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("restrict"),
  ],
);

export const canteenMenus = pgTable(
  "canteen_menus",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    price: bigint("price", { mode: "number" }).notNull(),
    isAvailable: boolean("is_available").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    unique("canteen_menus_id_org_key").on(t.id, t.orgId),
    index("canteen_menus_org_idx").on(t.orgId),
    check(
      "canteen_menus_price_check",
      sql`price >= 0 AND price <= 9007199254740991`,
    ),
  ],
);

export const canteenClaims = pgTable(
  "canteen_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    menuId: uuid("menu_id"),
    itemName: text("item_name").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    claimDate: date("claim_date").notNull(),
    approvalId: uuid("approval_id"),
    /** True while pending/approved; set false on rejection so employee may re-claim. */
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("canteen_claims_org_date_idx").on(t.orgId, t.claimDate),
    uniqueIndex("canteen_claims_org_emp_date_active_unique")
      .on(t.orgId, t.employeeId, t.claimDate)
      .where(sql`is_active = true`),
    check(
      "canteen_claims_amount_check",
      sql`amount >= 0 AND amount <= 9007199254740991`,
    ),
    foreignKey({
      name: "canteen_claims_approval_org_fk",
      columns: [t.approvalId, t.orgId],
      foreignColumns: [approvalRequests.id, approvalRequests.organizationId],
    }).onDelete("restrict"),
    foreignKey({
      name: "canteen_claims_employee_org_fk",
      columns: [t.employeeId, t.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "canteen_claims_menu_org_fk",
      columns: [t.menuId, t.orgId],
      foreignColumns: [canteenMenus.id, canteenMenus.orgId],
    }).onDelete("restrict"),
  ],
);

export const jobPostingStatusEnum = pgEnum("job_posting_status", [
  "open",
  "closed",
]);

export const candidateStageEnum = pgEnum("candidate_stage", [
  "applied",
  "screening",
  "interview",
  "offer",
  "hired",
  "rejected",
]);

export const jobPostings = pgTable(
  "job_postings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    departmentId: uuid("department_id"),
    branchId: uuid("branch_id"),
    status: jobPostingStatusEnum("status").notNull().default("open"),
    description: text("description"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    unique("job_postings_id_org_key").on(t.id, t.orgId),
    index("job_postings_org_status_idx").on(t.orgId, t.status),
    foreignKey({
      name: "job_postings_department_org_fk",
      columns: [t.departmentId, t.orgId],
      foreignColumns: [departments.id, departments.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "job_postings_branch_org_fk",
      columns: [t.branchId, t.orgId],
      foreignColumns: [branches.id, branches.orgId],
    }).onDelete("restrict"),
  ],
);

export const jobCandidates = pgTable(
  "job_candidates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    jobId: uuid("job_id").notNull(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    stage: candidateStageEnum("stage").notNull().default("applied"),
    interviewAt: timestamp("interview_at", { withTimezone: true }),
    notes: text("notes"),
    employeeId: uuid("employee_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("job_candidates_org_job_idx").on(t.orgId, t.jobId, t.stage),
    foreignKey({
      name: "job_candidates_job_org_fk",
      columns: [t.jobId, t.orgId],
      foreignColumns: [jobPostings.id, jobPostings.orgId],
    }).onDelete("cascade"),
    foreignKey({
      name: "job_candidates_employee_org_fk",
      columns: [t.employeeId, t.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("restrict"),
  ],
);

export const savingKindEnum = pgEnum("saving_kind", ["deposit", "withdrawal"]);

export const loanStatusEnum = pgEnum("loan_status", [
  "pending",
  "active",
  "paid",
  "rejected",
]);

export const employeeSavings = pgTable(
  "employee_savings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    kind: savingKindEnum("kind").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    note: text("note"),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("employee_savings_org_emp_idx").on(
      t.orgId,
      t.employeeId,
      t.recordedAt,
    ),
    check(
      "employee_savings_amount_check",
      sql`amount > 0 AND amount <= 9007199254740991`,
    ),
    foreignKey({
      name: "employee_savings_employee_org_fk",
      columns: [t.employeeId, t.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("restrict"),
  ],
);

export const employeeLoans = pgTable(
  "employee_loans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    principalAmount: bigint("principal_amount", { mode: "number" }).notNull(),
    installmentsTotal: integer("installments_total").notNull(),
    installmentsPaid: integer("installments_paid").notNull().default(0),
    monthlyInstallment: bigint("monthly_installment", {
      mode: "number",
    }).notNull(),
    purpose: text("purpose"),
    approvalId: uuid("approval_id"),
    status: loanStatusEnum("status").notNull().default("pending"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("employee_loans_org_emp_idx").on(t.orgId, t.employeeId, t.status),
    check(
      "employee_loans_amounts_check",
      sql`principal_amount > 0 AND principal_amount <= 9007199254740991 AND monthly_installment > 0 AND monthly_installment <= 9007199254740991`,
    ),
    check(
      "employee_loans_installments_check",
      sql`installments_total >= 1 AND installments_total <= 120 AND installments_paid >= 0 AND installments_paid <= installments_total`,
    ),
    foreignKey({
      name: "employee_loans_approval_org_fk",
      columns: [t.approvalId, t.orgId],
      foreignColumns: [approvalRequests.id, approvalRequests.organizationId],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_loans_employee_org_fk",
      columns: [t.employeeId, t.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("restrict"),
  ],
);

export type EmployeeShift = typeof employeeShifts.$inferSelect;
export type FieldVisit = typeof fieldVisits.$inferSelect;
export type Reimbursement = typeof reimbursements.$inferSelect;
export type CanteenMenu = typeof canteenMenus.$inferSelect;
export type CanteenClaim = typeof canteenClaims.$inferSelect;
export type JobPosting = typeof jobPostings.$inferSelect;
export type JobCandidate = typeof jobCandidates.$inferSelect;
export type EmployeeSaving = typeof employeeSavings.$inferSelect;
export type EmployeeLoan = typeof employeeLoans.$inferSelect;

export const officeWifi = pgTable(
  "office_wifi",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").notNull(),
    ssid: text("ssid").notNull(),
    notes: text("notes"),
  },
  (t) => [
    foreignKey({
      name: "office_wifi_branch_org_fk",
      columns: [t.branchId, t.orgId],
      foreignColumns: [branches.id, branches.orgId],
    }).onDelete("cascade"),
  ],
);

export const attendances = pgTable(
  "attendances",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    date: date("date").notNull(),
    checkInAt: timestamp("check_in_at", { withTimezone: true }),
    checkOutAt: timestamp("check_out_at", { withTimezone: true }),
    method: attendanceMethodEnum("method").notNull().default("manual"),
    status: attendanceStatusEnum("status").notNull().default("ontime"),
    overtimeMinutes: integer("overtime_minutes").notNull().default(0),
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    unique("attendances_employee_date_unique").on(table.employeeId, table.date),
    // Daily attendance per org (dashboard, recaps): without it an org_id +
    // date query scans every tenant's attendance.
    index("attendances_org_date_idx").on(table.orgId, table.date),
    foreignKey({
      name: "attendances_employee_org_fk",
      columns: [table.employeeId, table.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("cascade"),
  ],
);

export const leaveRequests = pgTable(
  "leave_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    type: leaveTypeEnum("type").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    reason: text("reason"),
    attachmentUrl: text("attachment_url"),
    /** approval_requests.id — rantai persetujuan (approval store). */
    approvalId: uuid("approval_id"),
    /** True while pending/approved; set false on rejection so employee may re-apply. */
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("leave_requests_org_emp_dates_idx").on(
      t.orgId,
      t.employeeId,
      t.startDate,
      t.endDate,
    ),
    check("leave_requests_dates_check", sql`end_date >= start_date`),
    foreignKey({
      name: "leave_requests_approval_org_fk",
      columns: [t.approvalId, t.orgId],
      foreignColumns: [approvalRequests.id, approvalRequests.organizationId],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_requests_employee_org_fk",
      columns: [t.employeeId, t.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("cascade"),
  ],
);

export const leaveBalances = pgTable(
  "leave_balances",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").notNull(),
    year: integer("year").notNull(),
    /** Jatah cuti & izin per tahun (hari). */
    cutiRemaining: integer("cuti_remaining").notNull().default(12),
    izinRemaining: integer("izin_remaining").notNull().default(12),
  },
  (table) => [
    unique("leave_balances_employee_year_unique").on(
      table.employeeId,
      table.year,
    ),
    foreignKey({
      name: "leave_balances_employee_org_fk",
      columns: [table.employeeId, table.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("cascade"),
  ],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // NOT NULL: every writer (recordAudit, seed) attributes an org; org-less
    // rows are unattributable (bughunt data-tenant).
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    entity: text("entity"),
    entityId: text("entity_id"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  // Org-scoped history filters org_id and sorts created_at (cubic P2 0000:2).
  (t) => [index("audit_logs_org_created_idx").on(t.orgId, t.createdAt)],
);

export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestId: text("request_id").notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    state: jsonb("state").$type<ApprovalRequest>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  // Request IDs are unique per organization, not globally: the org must
  // participate in the conflict invariant (cubic P1 store finding).
  (t) => [
    unique("approval_requests_org_request_unique").on(
      t.organizationId,
      t.requestId,
    ),
    unique("approval_requests_id_org_key").on(t.id, t.organizationId),
  ],
);

// ---------------------------------------------------------------------------
// Penggajian (payroll)
// ---------------------------------------------------------------------------

export const payrollRunStatusEnum = pgEnum("payroll_run_status", [
  "draft",
  "final",
]);

export const payrollRuns = pgTable(
  "payroll_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    month: integer("month").notNull(),
    status: payrollRunStatusEnum("status").notNull().default("draft"),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("payroll_runs_org_period_unique").on(
      table.orgId,
      table.year,
      table.month,
    ),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("payroll_runs_id_org_key").on(table.id, table.orgId),
  ],
);

export const payslips = pgTable(
  "payslips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(),
    employeeId: uuid("employee_id").notNull(),
    /** Hasil computePayslip (engine.ts) — bruto, potongan, net, breakdown. */
    breakdown: jsonb("breakdown").$type<PayslipBreakdown>().notNull(),
    /** Redundansi kueri cepat; sumber kebenaran tetap breakdown.net. */
    // bigint: int4 overflows past Rp2,1 miliar incl. THR (bughunt data-tenant).
    netAmount: bigint("net_amount", { mode: "number" }).notNull(),
  },
  (table) => [
    unique("payslips_run_employee_unique").on(table.runId, table.employeeId),
    check(
      "payslips_net_amount_check",
      sql`net_amount >= 0 AND net_amount <= 9007199254740991`,
    ),
    foreignKey({
      name: "payslips_run_org_fk",
      columns: [table.runId, table.orgId],
      foreignColumns: [payrollRuns.id, payrollRuns.orgId],
    }).onDelete("cascade"),
    foreignKey({
      name: "payslips_employee_org_fk",
      columns: [table.employeeId, table.orgId],
      foreignColumns: [employees.id, employees.orgId],
    }).onDelete("cascade"),
  ],
);

export type PayrollRun = typeof payrollRuns.$inferSelect;
export type Payslip = typeof payslips.$inferSelect;

// ---------------------------------------------------------------------------
// Proyek / Task / Timesheet
// ---------------------------------------------------------------------------

export const projectStatusEnum = pgEnum("project_status", [
  "planning",
  "active",
  "on_hold",
  "done",
  "cancelled",
]);

export const taskStatusEnum = pgEnum("task_status", [
  "todo",
  "in_progress",
  "review",
  "done",
  "blocked",
]);

export const taskPriorityEnum = pgEnum("task_priority", [
  "low",
  "medium",
  "high",
  "urgent",
]);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    // FK real: crm_companies sudah ada di schema (modul CRM).
    clientCompanyId: uuid("client_company_id"),
    name: text("name").notNull(),
    /** Auto-gen "PRJ-001" per org (project-repo.createProject). */
    code: text("code").notNull(),
    status: projectStatusEnum("status").notNull().default("planning"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  // Backstop race auto-gen code; juga mempercepat filter org+code.
  (t) => [
    unique("projects_org_code_unique").on(t.orgId, t.code),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("projects_id_org_key").on(t.id, t.orgId),
    foreignKey({
      name: "projects_company_org_fk",
      columns: [t.clientCompanyId, t.orgId],
      foreignColumns: [crmCompanies.id, crmCompanies.orgId],
    }).onDelete("restrict"),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    parentId: uuid("parent_id"),
    title: text("title").notNull(),
    description: text("description"),
    status: taskStatusEnum("status").notNull().default("todo"),
    priority: taskPriorityEnum("priority").notNull().default("medium"),
    assigneeId: uuid("assignee_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Urutan kanban dalam kolom status; renumber saat reorder. */
    position: integer("position").notNull().default(0),
    dueDate: date("due_date"),
    // Discriminator idempotensi harian: 'daily' task digenerate template,
    // 'manual' dibuat user — hanya 'daily' yang masuk unique partial index
    // (cubic P2 0010:1).
    source: taskSourceEnum("source").notNull().default("manual"),
    /** Tanggal generate (WIB) untuk task source='daily'; null untuk manual. */
    dailyForDate: date("daily_for_date"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  // Kanban: fetch kolom per proyek terurut posisi (cubic P2 0000:2).
  (t) => [
    index("tasks_project_status_pos_idx").on(t.projectId, t.status, t.position),
    // Daily generation idempotency: satu judul per proyek per hari — hanya
    // baris source='daily' (cubic P2 0010:1). Partial unique index manual:
    // Drizzle tak punya `.where()` untuk `unique()` constraint table-level.
    uniqueIndex("tasks_org_project_daily_title_unique")
      .on(t.orgId, t.projectId, t.dailyForDate, t.title)
      .where(sql`source = 'daily'`),
    // cubic schema.ts:449 — PostgreSQL menganggap NULL berbeda-beda di unique
    // index, jadi daily tanpa tanggal bisa lolos idempotensi. Backstop CHECK:
    // setiap task harian wajib punya daily_for_date.
    check(
      "tasks_daily_date_required",
      sql`source <> 'daily' OR daily_for_date IS NOT NULL`,
    ),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("tasks_id_org_key").on(t.id, t.orgId),
    foreignKey({
      name: "tasks_project_org_fk",
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
    }).onDelete("cascade"),
    foreignKey({
      name: "tasks_parent_org_fk",
      columns: [t.parentId, t.orgId],
      foreignColumns: [t.id, t.orgId],
    }).onDelete("restrict"),
  ],
);

export const taskTemplates = pgTable("task_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  priority: taskPriorityEnum("priority").notNull().default("medium"),
});

export const timesheets = pgTable(
  "timesheets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** Menit (bulat) saat stop; null selama timer terbuka. */
    minutes: integer("minutes"),
    notes: text("notes"),
  },
  (t) => [
    // Satu timer terbuka per user — backstop DB untuk cek service (race).
    uniqueIndex("timesheets_open_timer_unique")
      .on(t.userId)
      .where(sql`ended_at IS NULL`),
    index("timesheets_org_task_idx").on(t.orgId, t.taskId),
    foreignKey({
      name: "timesheets_task_org_fk",
      columns: [t.taskId, t.orgId],
      foreignColumns: [tasks.id, tasks.orgId],
    }).onDelete("cascade"),
  ],
);

export type Project = typeof projects.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type TaskTemplate = typeof taskTemplates.$inferSelect;
export type Timesheet = typeof timesheets.$inferSelect;

// ---------------------------------------------------------------------------
// CRM
// ---------------------------------------------------------------------------

export const crmDealStatusEnum = pgEnum("crm_deal_status", [
  "open",
  "won",
  "lost",
]);

export const crmQuotationStatusEnum = pgEnum("crm_quotation_status", [
  "draft",
  "sent",
  "accepted",
  "rejected",
]);

export const crmActivityTypeEnum = pgEnum("crm_activity_type", [
  "call",
  "task",
  "meeting",
  "note",
]);

export const crmCompanies = pgTable(
  "crm_companies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    industry: text("industry"),
    ownerUserId: uuid("owner_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  // Org-scoped company lists filter org_id + order name (cubic P2 0000:13).
  (t) => [
    // unique (org, name) sudah memenuhi filter/order org+name — index polos
    // duplikat hanya menambah biaya tulis (cubic P3 schema:525).
    unique("crm_companies_org_name_unique").on(t.orgId, t.name),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("crm_companies_id_org_key").on(t.id, t.orgId),
    // Case-variant dupes ("Acme" vs "ACME") bypass the byte-exact unique
    // above (bughunt data-tenant).
    uniqueIndex("crm_companies_org_lower_name_unique").on(
      t.orgId,
      sql`lower(${t.name})`,
    ),
  ],
);

export const crmContacts = pgTable(
  "crm_contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    companyId: uuid("company_id").notNull(),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    position: text("position"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("crm_contacts_org_company_idx").on(t.orgId, t.companyId),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("crm_contacts_id_org_key").on(t.id, t.orgId),
    // One email per org, case-insensitive; NULL emails unrestricted
    // (bughunt data-tenant).
    uniqueIndex("crm_contacts_org_lower_email_unique")
      .on(t.orgId, sql`lower(${t.email})`)
      .where(sql`email IS NOT NULL`),
    foreignKey({
      name: "crm_contacts_company_org_fk",
      columns: [t.companyId, t.orgId],
      foreignColumns: [crmCompanies.id, crmCompanies.orgId],
    }).onDelete("cascade"),
  ],
);

export const crmPipelines = pgTable(
  "crm_pipelines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    companyId: uuid("company_id").notNull(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    unique("crm_pipelines_org_company_name_unique").on(
      t.orgId,
      t.companyId,
      t.name,
    ),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("crm_pipelines_id_org_key").on(t.id, t.orgId),
    foreignKey({
      name: "crm_pipelines_company_org_fk",
      columns: [t.companyId, t.orgId],
      foreignColumns: [crmCompanies.id, crmCompanies.orgId],
    }).onDelete("cascade"),
  ],
);

export const crmStages = pgTable(
  "crm_stages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    pipelineId: uuid("pipeline_id").notNull(),
    name: text("name").notNull(),
    /** Urutan tampil kanban; 0 pertama. */
    position: integer("position").notNull(),
  },
  (t) => [
    unique("crm_stages_pipeline_position_unique").on(t.pipelineId, t.position),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("crm_stages_id_org_key").on(t.id, t.orgId),
    foreignKey({
      name: "crm_stages_pipeline_org_fk",
      columns: [t.pipelineId, t.orgId],
      foreignColumns: [crmPipelines.id, crmPipelines.orgId],
    }).onDelete("cascade"),
  ],
);

export const crmDeals = pgTable(
  "crm_deals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    pipelineId: uuid("pipeline_id").notNull(),
    // restrict: deal = catatan penjualan, stage berisi deal tidak boleh
    // terhapus diam-diam (cubic P2 schema:604).
    stageId: uuid("stage_id").notNull(),
    companyId: uuid("company_id").notNull(),
    contactId: uuid("contact_id"),
    // Deal owner; NULL = unassigned. Write-path authorization stays in the
    // service layer (bughunt data-tenant).
    ownerUserId: uuid("owner_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    /** Nilai deal, rupiah integer (assertSafeAmount). */
    // bigint mode number: assertSafeAmount mengizinkan sampai
    // MAX_SAFE_INTEGER, int4 rembes di > 2,1 miliar (cubic P2 schema:613).
    value: bigint("value", { mode: "number" }).notNull().default(0),
    status: crmDealStatusEnum("status").notNull().default("open"),
    quotationStatus: crmQuotationStatusEnum("quotation_status")
      .notNull()
      .default("draft"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  // Kanban board: ambil deals per org + pipeline, urut stage.
  (t) => [
    index("crm_deals_org_pipeline_idx").on(t.orgId, t.pipelineId),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("crm_deals_id_org_key").on(t.id, t.orgId),
    check(
      "crm_deals_value_check",
      sql`value >= 0 AND value <= 9007199254740991`,
    ),
    foreignKey({
      name: "crm_deals_pipeline_org_fk",
      columns: [t.pipelineId, t.orgId],
      foreignColumns: [crmPipelines.id, crmPipelines.orgId],
    }).onDelete("cascade"),
    foreignKey({
      name: "crm_deals_stage_org_fk",
      columns: [t.stageId, t.orgId],
      foreignColumns: [crmStages.id, crmStages.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "crm_deals_company_org_fk",
      columns: [t.companyId, t.orgId],
      foreignColumns: [crmCompanies.id, crmCompanies.orgId],
      // Restrict (cubic pr10 crm-repo:207): deleteCompany blocks on deals
      // via pre-check; races fail here and map to the same friendly error.
    }).onDelete("restrict"),
    foreignKey({
      name: "crm_deals_contact_org_fk",
      columns: [t.contactId, t.orgId],
      foreignColumns: [crmContacts.id, crmContacts.orgId],
    }).onDelete("restrict"),
  ],
);

export const crmActivities = pgTable(
  "crm_activities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    dealId: uuid("deal_id").notNull(),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    type: crmActivityTypeEnum("type").notNull(),
    content: text("content").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  // Timeline deal: filter deal_id, sort created_at desc.
  (t) => [
    index("crm_activities_deal_created_idx").on(t.dealId, t.createdAt),
    foreignKey({
      name: "crm_activities_deal_org_fk",
      columns: [t.dealId, t.orgId],
      foreignColumns: [crmDeals.id, crmDeals.orgId],
    }).onDelete("cascade"),
  ],
);

export type CrmCompany = typeof crmCompanies.$inferSelect;
export type CrmContact = typeof crmContacts.$inferSelect;
export type CrmPipeline = typeof crmPipelines.$inferSelect;
export type CrmStage = typeof crmStages.$inferSelect;
export type CrmDeal = typeof crmDeals.$inferSelect;
export type CrmActivity = typeof crmActivities.$inferSelect;

// ---------------------------------------------------------------------------
// Akuntansi (double-entry)
// ---------------------------------------------------------------------------

export const accountTypeEnum = pgEnum("account_type", [
  "asset",
  "liability",
  "equity",
  "revenue",
  "expense",
]);

export const journalStatusEnum = pgEnum("journal_status", ["draft", "posted"]);

export const journalSourceEnum = pgEnum("journal_source", [
  "manual",
  "invoice",
  "payment",
  "pos",
  "payroll",
  "depreciation",
]);

/** Sumber dana kas (pos transaksi tunai / transfer / QRIS). */
export const paymentMethodEnum = pgEnum("payment_method", [
  "cash",
  "transfer",
  "qris",
]);

export const inventoryReasonEnum = pgEnum("inventory_reason", [
  "sale",
  "restock",
  "adjust",
]);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    type: accountTypeEnum("type").notNull(),
    /** Parent account (chart of accounts bersarang); null = root. */
    parentId: uuid("parent_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Kode akun unik per org — chart of accounts rapi, filter org+code cepat.
    unique("accounts_org_code_unique").on(t.orgId, t.code),
    // Parent key utk FK komposit tenant-aware dari journal_lines (cubic pr8
    // schema:813): akun tidak bisa dikaitkan lintas org.
    unique("accounts_org_id_unique").on(t.orgId, t.id),
    foreignKey({
      name: "accounts_parent_org_fk",
      columns: [t.orgId, t.parentId],
      foreignColumns: [t.orgId, t.id],
    }).onDelete("restrict"),
  ],
);

export const inventoryMovements = pgTable(
  "inventory_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references((): AnyPgColumn => products.id, { onDelete: "restrict" }),
    /** Saldo berubah +qty (restock) / -qty (sale). */
    qtyDelta: integer("qty_delta").notNull(),
    reason: inventoryReasonEnum("reason").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Kartu stok per produk, urut waktu.
    index("inventory_movements_org_product_idx").on(
      t.orgId,
      t.productId,
      t.createdAt,
    ),
  ],
);

export const journalEntries = pgTable(
  "journal_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Nomor jurnal berurutan per org (max+1 in-tx, service.ts). */
    entryNumber: integer("entry_number").notNull(),
    date: date("date").notNull(),
    description: text("description"),
    status: journalStatusEnum("status").notNull().default("draft"),
    source: journalSourceEnum("source").notNull().default("manual"),
    /** Metode bayar untuk jurnal kas (null kalau bukan transaksi kas). */
    paymentMethod: paymentMethodEnum("payment_method"),
    /** Closing adjustment: ini jurnal pos closing yang menjaga rentang per periode */
    isClosingEntry: boolean("is_closing_entry").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    unique("journal_entries_org_number_unique").on(t.orgId, t.entryNumber),
    // Parent key utk FK komposit tenant-aware (cubic pr8 schema:902).
    unique("journal_entries_org_id_unique").on(t.orgId, t.id),
    index("journal_entries_org_date_idx").on(t.orgId, t.date),
  ],
);

export const journalLines = pgTable(
  "journal_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    entryId: uuid("entry_id")
      .notNull()
      .references((): AnyPgColumn => journalEntries.id, {
        onDelete: "cascade",
      }),
    accountId: uuid("account_id")
      .notNull()
      .references((): AnyPgColumn => accounts.id, { onDelete: "restrict" }),
    /** Rupiah integer >= 0 (assertSafeAmount); salah satu dari keduanya 0. */
    debit: bigint("debit", { mode: "number" }).notNull().default(0),
    credit: bigint("credit", { mode: "number" }).notNull().default(0),
    description: text("description"),
  },
  (t) => [
    index("journal_lines_org_account_idx").on(t.orgId, t.accountId),
    // FK komposit tenant-aware (cubic pr8 schema:813): entry & akun wajib
    // milik org yang sama dengan barisnya — cross-org tertolak di DB.
    foreignKey({
      name: "journal_lines_entry_org_fk",
      columns: [t.orgId, t.entryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "journal_lines_account_org_fk",
      columns: [t.orgId, t.accountId],
      foreignColumns: [accounts.orgId, accounts.id],
    }).onDelete("restrict"),
    // Tepat satu sisi positif (cubic pr8 schema:826) — (0,0) tak valid; batas
    // per baris = batas engine JS aman (MAX_LINE_AMOUNT), supaya setiap penulis
    // jurnal (invoice/POS/depresiasi) memakai constraint DB yang sama.
    check(
      "journal_lines_amounts_check",
      sql`debit >= 0 AND credit >= 0 AND debit <= 9007199254740991 AND credit <= 9007199254740991 AND (debit > 0 AND credit = 0 OR credit > 0 AND debit = 0)`,
    ),
  ],
);

export type Account = typeof accounts.$inferSelect;
export type JournalEntry = typeof journalEntries.$inferSelect;
export type JournalLine = typeof journalLines.$inferSelect;
export type InventoryMovement = typeof inventoryMovements.$inferSelect;

/** Periode fiskal per org (kalender bulan): closed = tidak bisa posting. */
export const fiscalPeriods = pgTable(
  "fiscal_periods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    periodStart: date("period_start").notNull(),
    closed: boolean("closed").notNull().default(false),
    closedBy: uuid("closed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [unique("fiscal_periods_org_start_unique").on(t.orgId, t.periodStart)],
);

export type FiscalPeriod = typeof fiscalPeriods.$inferSelect;

// ---------------------------------------------------------------------------
// Produk / POS
// ---------------------------------------------------------------------------

export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** SKU unik per org. */
    sku: text("sku").notNull(),
    /** Harga jual, rupiah integer (assertSafeAmount). */
    price: bigint("price", { mode: "number" }).notNull(),
    /** Saldo stok; kartu mutasinya inventory_movements. */
    stockQty: integer("stock_qty").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    unique("products_org_sku_unique").on(t.orgId, t.sku),
    check("products_stock_nonnegative", sql`stock_qty >= 0`),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("products_id_org_key").on(t.id, t.orgId),
    check(
      "products_price_check",
      sql`price >= 0 AND price <= 9007199254740991`,
    ),
  ],
);

/** Penjualan POS: header satu transaksi kasir. */
export const posSales = pgTable(
  "pos_sales",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Nomor struk per org, "SLS-001" (pola project-code). */
    saleNumber: text("sale_number").notNull(),
    /** Item POS dipakai: produk dipakai user, tidak di-link dokumen. */
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    paymentMethod: paymentMethodEnum("payment_method").notNull(),
    /** Tax 0..100 persen; default 0 (POS kecil tanpa PPN). */
    taxPct: integer("tax_pct").notNull().default(0),
    subtotal: bigint("subtotal", { mode: "number" }).notNull(),
    taxAmount: bigint("tax_amount", { mode: "number" }).notNull(),
    total: bigint("total", { mode: "number" }).notNull(),
    // Tanggal bisnis input kasir (cubic pr10 pos:366): createdAt milik DB
    // (stempel audit); sale_date mencatat hari transaksi — termasuk
    // checkout Rp0 yang tidak punya jurnal.
    saleDate: date("sale_date").notNull(),
    // FK tenant-aware: jurnal harus milik org yang sama (cubic pr8 :902).
    journalEntryId: uuid("journal_entry_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("pos_sales_org_number_unique").on(t.orgId, t.saleNumber),
    // FK komposit journalEntryId -> jurnal org yang sama (cubic pr8 :902).
    unique("pos_sales_org_id_unique").on(t.orgId, t.id),
    foreignKey({
      name: "pos_sales_journal_entry_org_fk",
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }),
    index("pos_sales_org_created_idx").on(t.orgId, t.createdAt),
    // Index saleDate ranges used by the AI monthly summary; without it,
    // each chat message scans every POS row for the organization.
    index("pos_sales_org_sale_date_idx").on(t.orgId, t.saleDate),
    check("pos_sales_tax_pct_check", sql`tax_pct >= 0 AND tax_pct <= 100`),
    check(
      "pos_sales_amounts_check",
      sql`subtotal >= 0 AND subtotal <= 9007199254740991 AND tax_amount >= 0 AND tax_amount <= 9007199254740991 AND total >= 0 AND total <= 9007199254740991`,
    ),
  ],
);

export const posSaleItems = pgTable(
  "pos_sale_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    saleId: uuid("sale_id").notNull(),
    productId: uuid("product_id").notNull(),
    productName: text("product_name").notNull(),
    qty: integer("qty").notNull(),
    unitPrice: bigint("unit_price", { mode: "number" }).notNull(),
    lineTotal: bigint("line_total", { mode: "number" }).notNull(),
  },
  (t) => [
    index("pos_sale_items_sale_idx").on(t.saleId),
    check("pos_sale_items_qty_check", sql`qty >= 1`),
    check(
      "pos_sale_items_amounts_check",
      sql`unit_price >= 0 AND unit_price <= 9007199254740991 AND line_total >= 0 AND line_total <= 9007199254740991`,
    ),
    foreignKey({
      name: "pos_sale_items_sale_org_fk",
      columns: [t.orgId, t.saleId],
      foreignColumns: [posSales.orgId, posSales.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "pos_sale_items_product_org_fk",
      columns: [t.productId, t.orgId],
      foreignColumns: [products.id, products.orgId],
    }).onDelete("restrict"),
  ],
);

export type Product = typeof products.$inferSelect;
export type PosSale = typeof posSales.$inferSelect;
export type PosSaleItem = typeof posSaleItems.$inferSelect;

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------

export const invoiceStatusEnum = pgEnum("invoice_status", [
  "draft",
  "sent",
  "paid",
  "overdue",
  "cancelled",
]);

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** "INV-001" per org (pola project-code, advisory lock). */
    invoiceNumber: text("invoice_number").notNull(),
    companyId: uuid("company_id").notNull(),
    contactId: uuid("contact_id"),
    status: invoiceStatusEnum("status").notNull().default("draft"),
    issueDate: date("issue_date").notNull(),
    dueDate: date("due_date").notNull(),
    taxPct: integer("tax_pct").notNull().default(0),
    subtotal: bigint("subtotal", { mode: "number" }).notNull(),
    taxAmount: bigint("tax_amount", { mode: "number" }).notNull(),
    total: bigint("total", { mode: "number" }).notNull(),
    /** Akumulasi dibayar; overpayment dicek service (recordPayment). */
    paidAmount: bigint("paid_amount", { mode: "number" }).notNull().default(0),
    journalEntryId: uuid("journal_entry_id"),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("invoices_org_number_unique").on(t.orgId, t.invoiceNumber),
    // FK komposit journalEntryId -> jurnal org yang sama (cubic pr8 :902).
    unique("invoices_org_id_unique").on(t.orgId, t.id),
    foreignKey({
      name: "invoices_journal_entry_org_fk",
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }),
    index("invoices_org_status_idx").on(t.orgId, t.status),
    check("invoices_tax_pct_check", sql`tax_pct >= 0 AND tax_pct <= 100`),
    check(
      "invoices_amounts_check",
      sql`subtotal >= 0 AND subtotal <= 9007199254740991 AND tax_amount >= 0 AND tax_amount <= 9007199254740991 AND total >= 0 AND total <= 9007199254740991 AND paid_amount >= 0 AND paid_amount <= 9007199254740991`,
    ),
    foreignKey({
      name: "invoices_company_org_fk",
      columns: [t.companyId, t.orgId],
      foreignColumns: [crmCompanies.id, crmCompanies.orgId],
    }).onDelete("restrict"),
    foreignKey({
      name: "invoices_contact_org_fk",
      columns: [t.contactId, t.orgId],
      foreignColumns: [crmContacts.id, crmContacts.orgId],
    }).onDelete("restrict"),
  ],
);

export const invoiceItems = pgTable(
  "invoice_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    invoiceId: uuid("invoice_id").notNull(),
    description: text("description").notNull(),
    qty: integer("qty").notNull(),
    unitPrice: bigint("unit_price", { mode: "number" }).notNull(),
    lineTotal: bigint("line_total", { mode: "number" }).notNull(),
  },
  (t) => [
    index("invoice_items_invoice_idx").on(t.invoiceId),
    check("invoice_items_qty_check", sql`qty >= 1`),
    check(
      "invoice_items_amounts_check",
      sql`unit_price >= 0 AND unit_price <= 9007199254740991 AND line_total >= 0 AND line_total <= 9007199254740991`,
    ),
    foreignKey({
      name: "invoice_items_invoice_org_fk",
      columns: [t.orgId, t.invoiceId],
      foreignColumns: [invoices.orgId, invoices.id],
    }).onDelete("cascade"),
  ],
);

/** Pembayaran invoice: satu baris = satu kas masuk + jurnal AR. */
export const invoicePayments = pgTable(
  "invoice_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    invoiceId: uuid("invoice_id").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    method: paymentMethodEnum("method").notNull(),
    paidAt: date("paid_at").notNull(),
    // FK tenant-aware: jurnal harus milik org yang sama (cubic pr8 :902).
    journalEntryId: uuid("journal_entry_id"),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // FK komposit journalEntryId -> jurnal org yang sama (cubic pr8 :902).
    foreignKey({
      name: "invoice_payments_journal_entry_org_fk",
      columns: [t.orgId, t.journalEntryId],
      foreignColumns: [journalEntries.orgId, journalEntries.id],
    }),
    index("invoice_payments_invoice_idx").on(t.invoiceId),
    check(
      "invoice_payments_amount_check",
      sql`amount >= 0 AND amount <= 9007199254740991`,
    ),
    foreignKey({
      name: "invoice_payments_invoice_org_fk",
      columns: [t.orgId, t.invoiceId],
      foreignColumns: [invoices.orgId, invoices.id],
    }).onDelete("cascade"),
  ],
);

export type Invoice = typeof invoices.$inferSelect;
export type InvoiceItem = typeof invoiceItems.$inferSelect;
export type InvoicePayment = typeof invoicePayments.$inferSelect;

// ---------------------------------------------------------------------------
// Anggaran (budget)
// ---------------------------------------------------------------------------

export const budgets = pgTable(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull(),
    /** "YYYY-MM" — bulan anggaran (kalender, WIB-neutral). */
    period: text("period").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("budgets_org_account_period_unique").on(
      t.orgId,
      t.accountId,
      t.period,
    ),
    check("budgets_period_format", sql`period ~ '^[0-9]{4}-[0-9]{2}$'`),
    check(
      "budgets_amount_check",
      sql`amount >= 0 AND amount <= 9007199254740991`,
    ),
    foreignKey({
      name: "budgets_account_org_fk",
      columns: [t.orgId, t.accountId],
      foreignColumns: [accounts.orgId, accounts.id],
    }).onDelete("cascade"),
  ],
);

export type Budget = typeof budgets.$inferSelect;

// ---------------------------------------------------------------------------
// Aset tetap (fixed assets)
// ---------------------------------------------------------------------------

export const assetStatusEnum = pgEnum("asset_status", ["active", "disposed"]);

export const fixedAssets = pgTable(
  "fixed_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    cost: bigint("cost", { mode: "number" }).notNull(),
    salvageValue: bigint("salvage_value", { mode: "number" })
      .notNull()
      .default(0),
    usefulLifeMonths: integer("useful_life_months").notNull(),
    acquiredDate: date("acquired_date").notNull(),
    /** Akumulasi penyusutan terbukui (redundansi; sumber: jurnal dep). */
    totalDepreciated: bigint("total_depreciated", { mode: "number" })
      .notNull()
      .default(0),
    status: assetStatusEnum("status").notNull().default("active"),
    disposalDate: date("disposal_date"),
    /** Idempotensi per bulan: period terakhir yang sudah didepresiasikan. */
    lastDepreciatedPeriod: text("last_depreciated_period"),
    depreciationExpenseAccountId: uuid(
      "depreciation_expense_account_id",
    ).notNull(),
    accumulatedDepreciationAccountId: uuid(
      "accumulated_depreciation_account_id",
    ).notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("fixed_assets_org_status_idx").on(t.orgId, t.status),
    check(
      "fixed_assets_depreciable_check",
      sql`salvage_value <= cost AND useful_life_months >= 1 AND useful_life_months <= 1200`,
    ),
    check(
      "fixed_assets_amounts_check",
      sql`cost >= 0 AND cost <= 9007199254740991 AND salvage_value >= 0 AND salvage_value <= 9007199254740991 AND total_depreciated >= 0 AND total_depreciated <= 9007199254740991`,
    ),
    foreignKey({
      name: "fixed_assets_expense_account_org_fk",
      columns: [t.orgId, t.depreciationExpenseAccountId],
      foreignColumns: [accounts.orgId, accounts.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "fixed_assets_accum_account_org_fk",
      columns: [t.orgId, t.accumulatedDepreciationAccountId],
      foreignColumns: [accounts.orgId, accounts.id],
    }).onDelete("restrict"),
  ],
);

export type FixedAsset = typeof fixedAssets.$inferSelect;

// ---------------- WhatsApp + AI (track: AI WhatsApp) ----------------

export const whatsappStatusEnum = pgEnum("whatsapp_status", [
  "disconnected",
  "qr",
  "connecting",
  "connected",
]);

export const whatsappOutboxStatusEnum = pgEnum("whatsapp_outbox_status", [
  "queued",
  /** Diklaim worker (atomik) sebelum sender dipanggil — cegah kirim ganda. */
  "sending",
  "sent",
  "failed",
]);

export const aiMessageRoleEnum = pgEnum("ai_message_role", [
  "user",
  "assistant",
]);

/** Satu sesi WhatsApp per org; status dikendalikan state machine murni. */
export const whatsappSessions = pgTable(
  "whatsapp_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    status: whatsappStatusEnum("status").notNull().default("disconnected"),
    /** Payload QR terakhir saat status "qr". */
    qrCode: text("qr_code"),
    /** Nomor telepon tersambung saat status "connected". */
    phone: text("phone"),
    /** Status kendali admin ('connected' | 'disconnected') yang dibaca worker Baileys. */
    desiredStatus: text("desired_status").notNull().default("connected"),
    /** Heartbeat terakhir dari proses worker untuk org ini. */
    workerHeartbeatAt: timestamp("worker_heartbeat_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    unique("whatsapp_sessions_org_unique").on(t.orgId),
    check(
      "whatsapp_sessions_desired_status_check",
      sql`desired_status IN ('connected', 'disconnected')`,
    ),
  ],
);

/** Antrean kirim WA; worker (src/lib/whatsapp/worker.ts) menguras baris queued. */
export const whatsappOutbox = pgTable(
  "whatsapp_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    message: text("message").notNull(),
    status: whatsappOutboxStatusEnum("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at"),
    /** Lease klaim worker (cubic pr10 wa-service:340): reclaim hanya boleh
     * mengambil baris sending yang lease-nya kedaluwarsa. */
    claimedAt: timestamp("claimed_at"),
    /** Token fencing per klaim agar worker basi tidak menimpa klaim aktif. */
    claimToken: text("claim_token"),
    /** Kunci idempotensi opsional per org (hanya unik bila NOT NULL). */
    dedupeKey: text("dedupe_key"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("whatsapp_outbox_org_status_idx").on(t.orgId, t.status),
    uniqueIndex("whatsapp_outbox_org_dedupe_unique")
      .on(t.orgId, t.dedupeKey)
      .where(sql`dedupe_key IS NOT NULL`),
  ],
);

/** Jenis pencocokan aturan auto-reply (src/lib/whatsapp/match.ts). */
export const whatsappMatchTypeEnum = pgEnum("whatsapp_match_type", [
  "exact",
  "contains",
  "prefix",
  "regex",
]);

/**
 * Aturan auto-reply WA per org (issue #15, story 82). Evaluasi: aturan
 * aktif diurutkan priority menaik, cocok pertama menang.
 */
export const whatsappAutoReplyRules = pgTable(
  "whatsapp_auto_reply_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Kata kunci / pola; untuk `regex` harus regex JS valid. */
    keyword: text("keyword").notNull(),
    matchType: whatsappMatchTypeEnum("match_type")
      .notNull()
      .default("contains"),
    /** Isi balasan otomatis. */
    reply: text("reply").notNull(),
    /** Prioritas: angka kecil dicek duluan. */
    priority: integer("priority").notNull().default(100),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("whatsapp_auto_reply_rules_org_idx").on(
      t.orgId,
      t.isActive,
      t.priority,
    ),
  ],
);

export const aiConversations = pgTable(
  "ai_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("ai_conversations_org_user_idx").on(t.orgId, t.userId),
    // Parent key for tenant-aware composite FKs (bughunt data-tenant).
    unique("ai_conversations_id_org_key").on(t.id, t.orgId),
  ],
);

export const aiMessages = pgTable(
  "ai_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    // Tenant binding (bughunt data-tenant): NOT NULL — writers always
    // set the conversation org; orphans deleted in 0030 (cubic pr10 0029:84).
    orgId: uuid("org_id").notNull(),
    role: aiMessageRoleEnum("role").notNull(),
    content: text("content").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("ai_messages_conversation_idx").on(t.conversationId, t.createdAt),
    foreignKey({
      name: "ai_messages_conversation_org_fk",
      columns: [t.conversationId, t.orgId],
      foreignColumns: [aiConversations.id, aiConversations.orgId],
    }).onDelete("cascade"),
  ],
);

export const aiMeetingRecaps = pgTable(
  "ai_meeting_recaps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    transcript: text("transcript").notNull(),
    summary: text("summary").notNull(),
    actionItems: jsonb("action_items").$type<string[]>().notNull().default([]),
    audioDurationSec: integer("audio_duration_sec"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("ai_meeting_recaps_org_created_idx").on(t.orgId, t.createdAt),
    check(
      "ai_meeting_recaps_duration_check",
      sql`audio_duration_sec IS NULL OR (audio_duration_sec >= 0 AND audio_duration_sec <= 86400)`,
    ),
  ],
);

export type WhatsappSession = typeof whatsappSessions.$inferSelect;
export type WhatsappOutboxRow = typeof whatsappOutbox.$inferSelect;
export type WhatsappAutoReplyRule = typeof whatsappAutoReplyRules.$inferSelect;
export type AiConversation = typeof aiConversations.$inferSelect;
export type AiMessage = typeof aiMessages.$inferSelect;
export type AiMeetingRecap = typeof aiMeetingRecaps.$inferSelect;

// ---------------- Team Chat + Drive (track: chat/drive) ----------------

/** chat_conversations.kind: saluran grup atau percakapan langsung 1:1. */
export const chatKindEnum = pgEnum("chat_kind", ["group", "direct"]);

export const chatConversations = pgTable(
  "chat_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: chatKindEnum("kind").notNull().default("group"),
    name: text("name"),
    /** Token acak per percakapan untuk slug ruang Jitsi; dirotasi saat offboarding anggota. */
    meetingToken: uuid("meeting_token").defaultRandom().notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Target FK komposit (id, org_id) — dirujuk chat_messages.
    unique("chat_conversations_id_org_key").on(t.id, t.orgId),
    index("chat_conversations_org_idx").on(t.orgId),
  ],
);

export const chatConversationMembers = pgTable(
  "chat_conversation_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Tenant binding (bughunt data-tenant): NOT NULL — writers always
    // set the conversation org; orphans deleted in 0030 (cubic pr10 0029:84).
    orgId: uuid("org_id").notNull(),
    joinedAt: timestamp("joined_at").defaultNow().notNull(),
  },
  (t) => [
    unique("chat_conv_members_conv_user_unique").on(t.conversationId, t.userId),
    index("chat_conv_members_user_idx").on(t.userId),
    foreignKey({
      name: "chat_conv_members_conversation_org_fk",
      columns: [t.conversationId, t.orgId],
      foreignColumns: [chatConversations.id, chatConversations.orgId],
    }).onDelete("cascade"),
    foreignKey({
      name: "chat_conv_members_member_org_fk",
      columns: [t.orgId, t.userId],
      foreignColumns: [orgMemberships.orgId, orgMemberships.userId],
    }).onDelete("cascade"),
  ],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id").notNull(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    // Kunci idempotensi kiriman klien (cubic pr10 chat:339): dedupe
    // konten+jendela salah menelan "ok","ok" legit. NULL = pengirim lama.
    clientMsgId: text("client_msg_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Satu kunci = satu pesan per conversation (NULL bebas ganda di PG).
    unique("chat_messages_conv_client_key_unique").on(
      t.conversationId,
      t.clientMsgId,
    ),
    // Pesan harus satu org dengan percakapannya (cubic schema.ts:1198).
    foreignKey({
      name: "chat_messages_conversation_org_fk",
      columns: [t.conversationId, t.orgId],
      foreignColumns: [chatConversations.id, chatConversations.orgId],
    }).onDelete("cascade"),
    index("chat_messages_conv_created_idx").on(t.conversationId, t.createdAt),
  ],
);

/**
 * Lampiran pesan suara per pesan chat (SPEC #62, Collab P1): audio disimpan
 * sebagai baris drive_files (kuota R2 ikut dihitung drive), satu pesan
 * maksimal satu voice note. URL putar di-presign saat render (GET 15 mnt).
 */
export const chatVoiceNotes = pgTable(
  "chat_voice_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    fileId: uuid("file_id")
      .notNull()
      .references(() => driveFiles.id, { onDelete: "cascade" }),
    /** Durasi detik (klaim klien, dijepit 1..600 saat kirim). */
    durationSec: integer("duration_sec").notNull().default(0),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    unique("chat_voice_notes_message_unique").on(t.messageId),
    check("chat_voice_notes_duration_check", sql`duration_sec >= 0`),
    check("chat_voice_notes_size_check", sql`size_bytes > 0`),
    index("chat_voice_notes_org_idx").on(t.orgId),
  ],
);

export const driveFolders = pgTable(
  "drive_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id"),
    name: text("name").notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Target FK komposit (id, org_id) — dirujuk drive_files.
    unique("drive_folders_id_org_key").on(t.id, t.orgId),
    // Nama folder unik per induk (root = parent NULL). Enforce app-side untuk
    // NULL parent; index berikut mendukung pencarian.
    unique("drive_folders_org_parent_name_unique").on(
      t.orgId,
      t.parentId,
      t.name,
    ),
    index("drive_folders_org_parent_idx").on(t.orgId, t.parentId),
    foreignKey({
      name: "drive_folders_parent_org_fk",
      columns: [t.parentId, t.orgId],
      foreignColumns: [t.id, t.orgId],
    }).onDelete("cascade"),
  ],
);

/** Status unggah drive: pending (reservasi kuota) -> confirmed. */
export const driveFileStatus = pgEnum("drive_file_status", [
  "pending",
  "confirmed",
]);

export const driveFiles = pgTable(
  "drive_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    folderId: uuid("folder_id"),
    key: text("key").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    uploadedBy: uuid("uploaded_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Pending: presigned tapi belum dikonfirmasi (quota reservation). */
    status: driveFileStatus().notNull().default("pending"),
    confirmedAt: timestamp("confirmed_at"),
    /** Deadline unggah; pending lewat ini dianggap kadaluarsa. */
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Folder harus satu org dengan file-nya (cubic schema.ts:1198); NULL
    // folderId = root, FK tetap lolos (MATCH SIMPLE).
    foreignKey({
      name: "drive_files_folder_org_fk",
      columns: [t.folderId, t.orgId],
      foreignColumns: [driveFolders.id, driveFolders.orgId],
    }).onDelete("cascade"),
    unique("drive_files_key_unique").on(t.key),
    index("drive_files_org_folder_idx").on(t.orgId, t.folderId),
  ],
);

export type ChatConversation = typeof chatConversations.$inferSelect;
export type ChatConversationMember =
  typeof chatConversationMembers.$inferSelect;
export type ChatMessage = typeof chatMessages.$inferSelect;
export type ChatVoiceNote = typeof chatVoiceNotes.$inferSelect;
export type DriveFolder = typeof driveFolders.$inferSelect;
export type DriveFile = typeof driveFiles.$inferSelect;
export type DriveFileStatus = (typeof driveFileStatus.enumValues)[number];

// ---------------- LMS + Pengumuman + Review 360 ----------------

/** LMS: kursus pelatihan per org. */
export const courses = pgTable(
  "courses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    unique("courses_org_title_unique").on(t.orgId, t.title),
    // Target FK komposit (id, org_id) — dirujuk materials & completions.
    unique("courses_id_org_key").on(t.id, t.orgId),
    index("courses_org_idx").on(t.orgId, t.createdAt),
  ],
);

export const courseMaterials = pgTable(
  "course_materials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    courseId: uuid("course_id").notNull(),
    title: text("title").notNull(),
    content: text("content").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Materi harus satu org dengan kursus-nya (cubic schema.ts:1198).
    foreignKey({
      name: "course_materials_course_org_fk",
      columns: [t.courseId, t.orgId],
      foreignColumns: [courses.id, courses.orgId],
    }).onDelete("cascade"),
    index("course_materials_course_idx").on(t.courseId),
  ],
);

/** Penyelesaian kursus: satu kali per (org, kursus, user). */
export const courseCompletions = pgTable(
  "course_completions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    courseId: uuid("course_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    completedAt: timestamp("completed_at").defaultNow().notNull(),
  },
  (t) => [
    // Kursus harus satu org dengan completion-nya (cubic schema.ts:1198).
    foreignKey({
      name: "course_completions_course_org_fk",
      columns: [t.courseId, t.orgId],
      foreignColumns: [courses.id, courses.orgId],
    }).onDelete("cascade"),
    unique("course_completions_org_course_user_unique").on(
      t.orgId,
      t.courseId,
      t.userId,
    ),
  ],
);

export const announcements = pgTable(
  "announcements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [index("announcements_org_created_idx").on(t.orgId, t.createdAt)],
);

export const reviewFormStatusEnum = pgEnum("review_form_status", [
  "draft",
  "active",
  "closed",
]);

export const reviewPeriodStatusEnum = pgEnum("review_period_status", [
  "draft",
  "open",
  "closed",
]);

/** Hubungan penilai -> yang dinilai. */
export const reviewRelationEnum = pgEnum("review_relation", [
  "peer",
  "subordinate",
  "self",
  "supervisor",
]);

export const reviewAssignmentStatusEnum = pgEnum("review_assignment_status", [
  "pending",
  "submitted",
]);

export interface ReviewFormField {
  key: string;
  label: string;
  type: "text" | "textarea" | "number" | "select" | "checkbox";
  required?: boolean;
  /** Wajib untuk type "select". */
  options?: string[];
  min?: number;
  max?: number;
}

/** Form penilaian. slug diisi saat publish; dipakai halaman publik. */
export const reviewForms = pgTable(
  "review_forms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    status: reviewFormStatusEnum("status").notNull().default("draft"),
    slug: text("slug").unique(),
    fields: jsonb("fields").$type<ReviewFormField[]>().notNull().default([]),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Target FK komposit (id, org_id) — dirujuk review_periods.
    unique("review_forms_id_org_key").on(t.id, t.orgId),
    index("review_forms_org_status_idx").on(t.orgId, t.status),
  ],
);

export const reviewPeriods = pgTable(
  "review_periods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    formId: uuid("form_id").notNull(),
    title: text("title").notNull(),
    status: reviewPeriodStatusEnum("status").notNull().default("draft"),
    startDate: date("start_date"),
    endDate: date("end_date"),
    /** Hasil agregat rata-rata per reviewee, ditulis saat closePeriod. */
    results: jsonb("results"),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Form harus satu org dengan period-nya (cubic schema.ts:1198).
    foreignKey({
      name: "review_periods_form_org_fk",
      columns: [t.formId, t.orgId],
      foreignColumns: [reviewForms.id, reviewForms.orgId],
    }).onDelete("cascade"),
    // Target FK komposit (id, org_id) — dirujuk review_assignments.
    unique("review_periods_id_org_key").on(t.id, t.orgId),
    index("review_periods_org_status_idx").on(t.orgId, t.status),
  ],
);

export const reviewAssignments = pgTable(
  "review_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    // FK komposit (period_id, org_id) -> review_periods(org_id, id): baris
    // assignment dijamin satu org dengan period-nya (cubic schema.ts:1198).
    periodId: uuid("period_id").notNull(),
    reviewerUserId: uuid("reviewer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    revieweeUserId: uuid("reviewee_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    // Keanggotaan penilai & yang dinilai di org yang sama (cubic 0022:101):
    // FK komposit ke org_memberships(org_id, user_id) — DB menolak anggota
    // lintas-org tanpa andal cek aplikasi.
    relation: reviewRelationEnum("relation").notNull().default("peer"),
    status: reviewAssignmentStatusEnum("status").notNull().default("pending"),
    /** Token acak untuk tautan publik (?a=...) agar assignment.id internal tidak terekspos. */
    publicToken: uuid("public_token").defaultRandom().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    // Period harus satu org dengan assignment (cubic schema.ts:1198).
    foreignKey({
      name: "review_assignments_period_org_fk",
      columns: [t.periodId, t.orgId],
      foreignColumns: [reviewPeriods.id, reviewPeriods.orgId],
    }).onDelete("cascade"),
    // Penilai & yang dinilai wajib anggota org ini (cubic 0022:101): FK
    // komposit ke org_memberships(org_id, user_id) — DB menolak lintas-org.
    foreignKey({
      name: "review_assignments_reviewer_member_fk",
      columns: [t.orgId, t.reviewerUserId],
      foreignColumns: [orgMemberships.orgId, orgMemberships.userId],
    }).onDelete("restrict"),
    foreignKey({
      name: "review_assignments_reviewee_member_fk",
      columns: [t.orgId, t.revieweeUserId],
      foreignColumns: [orgMemberships.orgId, orgMemberships.userId],
    }).onDelete("restrict"),
    unique("review_assignments_triple_unique").on(
      t.periodId,
      t.reviewerUserId,
      t.revieweeUserId,
    ),
    unique("review_assignments_public_token_unique").on(t.publicToken),
    // Target FK komposit (id, org_id) — dirujuk review_responses.
    unique("review_assignments_id_org_key").on(t.id, t.orgId),
    index("review_assignments_org_period_idx").on(t.orgId, t.periodId),
  ],
);

/** Satu respons per assignment (unique assignment_id + status flip). */
export const reviewResponses = pgTable(
  "review_responses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    assignmentId: uuid("assignment_id").notNull(),
    answers: jsonb("answers").$type<Record<string, unknown>>().notNull(),
    /** Null = submit anonim lewat link publik. */
    submittedByUserId: uuid("submitted_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    submittedAt: timestamp("submitted_at").defaultNow().notNull(),
  },
  (t) => [
    // Response harus satu org dengan assignment-nya (cubic schema.ts:1198).
    foreignKey({
      name: "review_responses_assignment_org_fk",
      columns: [t.assignmentId, t.orgId],
      foreignColumns: [reviewAssignments.id, reviewAssignments.orgId],
    }).onDelete("cascade"),
    unique("review_responses_assignment_unique").on(t.assignmentId),
  ],
);

export type Course = typeof courses.$inferSelect;
export type CourseMaterial = typeof courseMaterials.$inferSelect;
export type CourseCompletion = typeof courseCompletions.$inferSelect;
export type Announcement = typeof announcements.$inferSelect;
export type ReviewForm = typeof reviewForms.$inferSelect;
export type ReviewPeriod = typeof reviewPeriods.$inferSelect;
export type ReviewAssignment = typeof reviewAssignments.$inferSelect;
export type ReviewResponse = typeof reviewResponses.$inferSelect;
