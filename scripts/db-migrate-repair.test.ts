import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
import {
  buildRepairPlan,
  computeMigrationHash,
  loadMigrations,
  validateJournalMonotonicity,
  type Journal,
  type MigrationRow,
  type RepairStep,
  type SchemaCatalog,
} from "./db-migrate-repair";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = join(REPO_ROOT, "drizzle");

function realJournal(): Journal {
  return JSON.parse(
    readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"),
  );
}

describe("drizzle/meta/_journal.json (issue #23 regression)", () => {
  it("orders every migration by a strictly increasing when", () => {
    expect(validateJournalMonotonicity(realJournal())).toEqual([]);
  });

  it("places 0030..0032 between 0029 and 0033", () => {
    const when = realJournal().entries.map((entry) => entry.when);
    expect(when.slice(29, 34)).toEqual([
      1792700012000, // 0029_silky_marvel_zombies
      1792700013000, // 0030_sturdy_jasper_sitwell
      1792700014000, // 0031_mean_kinsey_walden
      1792700015000, // 0032_soft_the_fury
      1792711259564, // 0033_abnormal_ironclad
    ]);
  });

  it("points every tag at an existing drizzle/<tag>.sql", () => {
    for (const entry of realJournal().entries) {
      expect(existsSync(join(MIGRATIONS, `${entry.tag}.sql`)), entry.tag).toBe(
        true,
      );
    }
  });

  it("chains every snapshot prevId back to zero without breaks", () => {
    let prev = "00000000-0000-0000-0000-000000000000";
    for (const entry of realJournal().entries) {
      const idx = String(entry.idx).padStart(4, "0");
      const snap = JSON.parse(
        readFileSync(join(MIGRATIONS, "meta", `${idx}_snapshot.json`), "utf8"),
      ) as { id: string; prevId: string };
      expect(snap.prevId, `${idx}_snapshot.json`).toBe(prev);
      prev = snap.id;
    }
  });

  it("creates every table and enum in 0001_snapshot across 0000 and 0001 SQL", () => {
    const snap01 = JSON.parse(
      readFileSync(join(MIGRATIONS, "meta", "0001_snapshot.json"), "utf8"),
    ) as {
      tables: Record<string, { name: string }>;
      enums: Record<string, { name: string }>;
    };
    const sql00 = readFileSync(
      join(MIGRATIONS, `${realJournal().entries[0].tag}.sql`),
      "utf8",
    );
    const sql01 = readFileSync(
      join(MIGRATIONS, `${realJournal().entries[1].tag}.sql`),
      "utf8",
    );
    const baseline = `${sql00}\n${sql01}`;
    for (const table of Object.values(snap01.tables)) {
      expect(baseline, `CREATE TABLE ${table.name}`).toContain(
        `CREATE TABLE "${table.name}"`,
      );
    }
    for (const enumType of Object.values(snap01.enums)) {
      expect(baseline, `CREATE TYPE ${enumType.name}`).toContain(
        `"${enumType.name}" AS ENUM`,
      );
    }
  });
});

describe("validateJournalMonotonicity", () => {
  it("names the entry whose when does not increase", () => {
    const journal = realJournal();
    journal.entries[30].when = 1792540813752; // the pre-repair value
    expect(validateJournalMonotonicity(journal)).toEqual([
      expect.stringContaining("0030_sturdy_jasper_sitwell"),
    ]);
  });

  it("names an entry whose when equals the previous one", () => {
    const journal = realJournal();
    journal.entries[7].when = journal.entries[6].when;
    expect(validateJournalMonotonicity(journal)).toEqual([
      expect.stringContaining("0007_brown_gabe_jones"),
    ]);
  });

  it("names an entry that is out of idx order", () => {
    const journal = realJournal();
    journal.entries[3].idx = 9;
    expect(validateJournalMonotonicity(journal)).toEqual([
      expect.stringContaining("0003_wandering_kid_colt"),
    ]);
  });

  it("names a tag whose number disagrees with its idx", () => {
    const journal = realJournal();
    journal.entries[12].tag = "0021_unusual_fallen_one";
    expect(validateJournalMonotonicity(journal)).toEqual([
      expect.stringContaining("0021_unusual_fallen_one"),
    ]);
  });
});

describe("computeMigrationHash", () => {
  it("is the SHA-256 of the file text", () => {
    expect(computeMigrationHash("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("loadMigrations", () => {
  it("matches what drizzle-orm's own reader hashes and splits", () => {
    const drizzle = readMigrationFiles({ migrationsFolder: MIGRATIONS });
    const migrations = loadMigrations(MIGRATIONS);
    expect(migrations).toHaveLength(realJournal().entries.length);
    for (const [i, migration] of migrations.entries()) {
      expect(migration.when).toBe(drizzle[i].folderMillis);
      expect(migration.hash).toBe(drizzle[i].hash);
      expect(migration.hash).toBe(
        computeMigrationHash(
          readFileSync(join(MIGRATIONS, `${migration.tag}.sql`), "utf8"),
        ),
      );
      expect(migration.statements).toEqual(drizzle[i].sql);
    }
  });

  it("refuses a journal whose when values are not increasing", () => {
    const folder = mkdtempSync(join(tmpdir(), "db-migrate-repair-"));
    try {
      mkdirSync(join(folder, "meta"));
      const journal = realJournal();
      journal.entries[31].when = 1792541732802; // the pre-repair value
      writeFileSync(
        join(folder, "meta", "_journal.json"),
        JSON.stringify(journal),
      );
      expect(() => loadMigrations(folder)).toThrow(/0031_mean_kinsey_walden/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// buildRepairPlan. Catalog fixtures below are hand-written descriptions of
// database states, taken from reading the SQL files in drizzle/. They list
// only the objects the repair inspects.

interface Shape {
  tables?: string[];
  /** `"table.column"` -> NOT NULL. */
  columns?: Record<string, boolean>;
  /** constraint name -> FK ON DELETE / ON UPDATE codes (a, r, c, n, d); null for non-FKs. */
  constraints?: Record<string, { onDelete: string; onUpdate: string } | null>;
  /** Constraints removed by this migration (so later shapes can model drops). */
  droppedConstraints?: string[];
  /** CHECK constraint name -> pg_get_constraintdef expression. */
  checkDefs?: Record<string, string>;
  indexes?: string[];
  types?: string[];
  /** `"enum_type.value"` entries. */
  enumValues?: string[];
  extensions?: string[];
}

/** Later shapes override earlier ones, so a state can be written as "after X plus Y". */
function catalog(...shapes: Shape[]): SchemaCatalog {
  const tables = new Set<string>();
  const columns = new Map<string, boolean>();
  const constraints = new Map<
    string,
    { onDelete: string; onUpdate: string } | null
  >();
  let checkDefs: Map<string, string> | undefined;
  const indexes = new Set<string>();
  const types = new Set<string>();
  const enumValues = new Set<string>();
  let extensions: Set<string> | undefined;
  for (const shape of shapes) {
    shape.tables?.forEach((t) => tables.add(t));
    Object.entries(shape.columns ?? {}).forEach(([k, v]) => columns.set(k, v));
    Object.entries(shape.constraints ?? {}).forEach(([k, v]) =>
      constraints.set(k, v),
    );
    shape.droppedConstraints?.forEach((k) => constraints.delete(k));
    if (shape.checkDefs) {
      checkDefs ??= new Map<string, string>();
      Object.entries(shape.checkDefs).forEach(([k, v]) => checkDefs!.set(k, v));
    }
    shape.indexes?.forEach((i) => indexes.add(i));
    shape.types?.forEach((t) => types.add(t));
    shape.enumValues?.forEach((v) => enumValues.add(v));
    if (shape.extensions) {
      extensions ??= new Set<string>();
      shape.extensions.forEach((e) => extensions!.add(e));
    }
  }
  return {
    tables,
    columns,
    constraints,
    checkDefs,
    indexes,
    types,
    enumValues,
    extensions,
  };
}

const SET_NULL = { onDelete: "n", onUpdate: "a" };

/** The nine composite FKs 0030 turns from ON DELETE set null into restrict. */
const NINE_FKS = [
  "accounts_parent_org_fk",
  "crm_deals_company_org_fk",
  "crm_deals_contact_org_fk",
  "employees_branch_org_fk",
  "employees_department_org_fk",
  "employees_position_org_fk",
  "invoices_contact_org_fk",
  "projects_company_org_fk",
  "tasks_parent_org_fk",
];

function fkRules(onDelete: string) {
  return Object.fromEntries(
    NINE_FKS.map((name) => [name, { onDelete, onUpdate: "a" }]),
  );
}

/** Right after 0029: what a database looks like when 0030 was skipped. */
const AFTER_0029: Shape = {
  tables: [
    "organizations",
    "accounts",
    "crm_deals",
    "employees",
    "invoices",
    "projects",
    "tasks",
    "ai_messages",
    "chat_conversation_members",
    "pos_sales",
    "whatsapp_outbox",
    "chat_messages",
  ],
  columns: {
    "ai_messages.org_id": false,
    "chat_conversation_members.org_id": false,
  },
  constraints: { tasks_daily_date_required: null, ...fkRules("n") },
  indexes: [
    "tasks_org_project_daily_title_unique",
    "crm_companies_org_lower_name_unique",
  ],
};

const ARTIFACTS_0030: Shape = {
  columns: {
    "ai_messages.org_id": true,
    "chat_conversation_members.org_id": true,
    "pos_sales.sale_date": true,
    "whatsapp_outbox.claimed_at": false,
  },
  constraints: { ...fkRules("r"), employees_org_user_unique: null },
};

const ARTIFACTS_0031: Shape = {
  columns: { "chat_messages.client_msg_id": false },
  constraints: { chat_messages_conv_client_key_unique: null },
};

const ARTIFACTS_0032: Shape = { indexes: ["pos_sales_org_sale_date_idx"] };

const CASCADE = { onDelete: "c", onUpdate: "a" };

const ARTIFACTS_0033: Shape = {
  tables: ["chat_voice_notes", "employee_penalties"],
  types: ["penalty_severity"],
  constraints: {
    chat_voice_notes_org_id_organizations_id_fk: CASCADE,
    chat_voice_notes_message_id_chat_messages_id_fk: CASCADE,
    chat_voice_notes_file_id_drive_files_id_fk: CASCADE,
    employee_penalties_org_id_organizations_id_fk: CASCADE,
    employee_penalties_issued_by_users_id_fk: SET_NULL,
    employee_penalties_employee_org_fk: CASCADE,
  },
  indexes: ["chat_voice_notes_org_idx", "employee_penalties_org_employee_idx"],
};

const ARTIFACTS_0034: Shape = {
  tables: ["whatsapp_auto_reply_rules"],
  types: ["whatsapp_match_type"],
  constraints: {
    whatsapp_auto_reply_rules_org_id_organizations_id_fk: CASCADE,
  },
  indexes: ["whatsapp_auto_reply_rules_org_idx"],
};

/** What 0035 adds: employee WhatsApp number + opt-in, org kill-switch. */
const ARTIFACTS_0035: Shape = {
  columns: {
    "employees.phone": false,
    "employees.wa_notify_opt_in": true,
    "organizations.wa_notify_enabled": true,
  },
};

const RESTRICT = { onDelete: "r", onUpdate: "a" };

/** What 0036 adds: the per-org daily attendance index. */
const ARTIFACTS_0036: Shape = { indexes: ["attendances_org_date_idx"] };

/** What 0037 adds: M0 schema extensions, enums, HRM tables, WA dedupe, publicToken, FKs. */
const ARTIFACTS_0037: Shape = {
  tables: [
    "ai_meeting_recaps",
    "canteen_claims",
    "canteen_menus",
    "employee_loans",
    "employee_savings",
    "employee_shifts",
    "field_visits",
    "job_candidates",
    "job_postings",
    "reimbursements",
  ],
  types: [
    "candidate_stage",
    "job_posting_status",
    "loan_status",
    "reimbursement_kind",
    "saving_kind",
  ],
  enumValues: ["attendance_status.wfa", "leave_type.wfa"],
  columns: {
    "review_assignments.public_token": true,
    "whatsapp_outbox.dedupe_key": false,
  },
  constraints: {
    ai_meeting_recaps_org_id_organizations_id_fk: CASCADE,
    ai_meeting_recaps_user_id_users_id_fk: SET_NULL,
    canteen_claims_org_id_organizations_id_fk: CASCADE,
    canteen_claims_approval_id_approval_requests_id_fk: SET_NULL,
    canteen_claims_employee_org_fk: CASCADE,
    canteen_claims_menu_org_fk: SET_NULL,
    canteen_menus_org_id_organizations_id_fk: CASCADE,
    employee_loans_org_id_organizations_id_fk: CASCADE,
    employee_loans_approval_id_approval_requests_id_fk: SET_NULL,
    employee_loans_employee_org_fk: CASCADE,
    employee_savings_org_id_organizations_id_fk: CASCADE,
    employee_savings_employee_org_fk: CASCADE,
    shifts_id_org_key: null,
    employee_shifts_org_id_organizations_id_fk: CASCADE,
    employee_shifts_employee_org_fk: CASCADE,
    employee_shifts_shift_org_fk: RESTRICT,
    employee_shifts_branch_org_fk: RESTRICT,
    field_visits_org_id_organizations_id_fk: CASCADE,
    field_visits_employee_org_fk: CASCADE,
    job_candidates_org_id_organizations_id_fk: CASCADE,
    job_candidates_job_org_fk: CASCADE,
    job_candidates_employee_org_fk: SET_NULL,
    job_postings_org_id_organizations_id_fk: CASCADE,
    job_postings_department_org_fk: RESTRICT,
    job_postings_branch_org_fk: RESTRICT,
    reimbursements_org_id_organizations_id_fk: CASCADE,
    reimbursements_approval_id_approval_requests_id_fk: SET_NULL,
    reimbursements_employee_org_fk: CASCADE,
    leave_requests_approval_id_approval_requests_id_fk: SET_NULL,
    review_assignments_reviewer_member_fk: RESTRICT,
    review_assignments_reviewee_member_fk: RESTRICT,
    review_assignments_public_token_unique: null,
    employees_base_salary_check: null,
  },
  indexes: [
    "ai_meeting_recaps_org_created_idx",
    "canteen_claims_org_date_idx",
    "canteen_menus_org_idx",
    "employee_loans_org_emp_idx",
    "employee_savings_org_emp_idx",
    "employee_shifts_org_emp_idx",
    "field_visits_org_visited_idx",
    "job_candidates_org_job_idx",
    "job_postings_org_status_idx",
    "reimbursements_org_created_idx",
    "whatsapp_outbox_org_dedupe_unique",
  ],
};

/** What 0038 adds: org_invitations, soft-revoke, composite approval FKs, RESTRICT FKs, overlap exclusion, safe bigint CHECKs. */
const ARTIFACTS_0038: Shape = {
  extensions: ["btree_gist"],
  tables: ["org_invitations"],
  types: ["org_invitation_status"],
  columns: {
    "canteen_claims.is_active": true,
    "chat_conversations.meeting_token": true,
    "leave_requests.is_active": true,
    "org_memberships.revoked_at": false,
    "whatsapp_outbox.claim_token": false,
    "whatsapp_sessions.desired_status": true,
    "whatsapp_sessions.worker_heartbeat_at": false,
  },
  droppedConstraints: [
    "canteen_claims_approval_id_approval_requests_id_fk",
    "employee_loans_approval_id_approval_requests_id_fk",
    "leave_requests_approval_id_approval_requests_id_fk",
    "reimbursements_approval_id_approval_requests_id_fk",
  ],
  constraints: {
    org_invitations_org_id_organizations_id_fk: CASCADE,
    org_invitations_invited_by_users_id_fk: SET_NULL,
    approval_requests_id_org_key: null,
    canteen_claims_approval_org_fk: RESTRICT,
    canteen_claims_employee_org_fk: RESTRICT,
    canteen_claims_menu_org_fk: RESTRICT,
    employee_loans_approval_org_fk: RESTRICT,
    employee_loans_employee_org_fk: RESTRICT,
    employee_savings_employee_org_fk: RESTRICT,
    job_candidates_employee_org_fk: RESTRICT,
    leave_requests_approval_org_fk: RESTRICT,
    reimbursements_approval_org_fk: RESTRICT,
    reimbursements_employee_org_fk: RESTRICT,
    review_assignments_reviewer_user_id_users_id_fk: RESTRICT,
    review_assignments_reviewee_user_id_users_id_fk: RESTRICT,
    leave_requests_no_overlap: null,
    employee_shifts_org_emp_date_unique: null,
    ai_meeting_recaps_duration_check: null,
    budgets_amount_check: null,
    crm_deals_value_check: null,
    fixed_assets_depreciable_check: null,
    fixed_assets_amounts_check: null,
    invoice_items_amounts_check: null,
    invoice_payments_amount_check: null,
    invoices_amounts_check: null,
    payslips_net_amount_check: null,
    pos_sale_items_amounts_check: null,
    pos_sales_amounts_check: null,
    products_price_check: null,
    whatsapp_sessions_desired_status_check: null,
  },
  indexes: [
    "org_invitations_org_email_pending_unique",
    "org_invitations_lower_email_status_idx",
    "canteen_claims_org_emp_date_active_unique",
    "employees_org_no_lower_unique",
    "leave_requests_org_emp_dates_idx",
  ],
};

/** History rows as Drizzle writes them for the given migrations. */
function history(
  migrations: ReturnType<typeof loadMigrations>,
  applied: number[],
): MigrationRow[] {
  return applied.map((idx, i) => {
    const migration = migrations[idx];
    return { id: i + 1, hash: migration.hash, createdAt: migration.when };
  });
}

/** First line of a statement chunk that is neither blank nor a `--` comment. */
function head(sql: string): string {
  return sql
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("--"))!;
}

const MIGRATIONS_LOADED = loadMigrations(MIGRATIONS);
const EVERY = MIGRATIONS_LOADED.map((m) => m.idx);

type Plan = ReturnType<typeof buildRepairPlan>;
type SqlStep = Extract<RepairStep, { kind: "sql" }>;
type RecordStep = Extract<RepairStep, { kind: "record" }>;

function sqlSteps(plan: Plan): SqlStep[] {
  return plan.steps.filter((step): step is SqlStep => step.kind === "sql");
}

function recordSteps(plan: Plan): RecordStep[] {
  return plan.steps.filter(
    (step): step is RecordStep => step.kind === "record",
  );
}

const COMPLETE = catalog(
  AFTER_0029,
  ARTIFACTS_0030,
  ARTIFACTS_0031,
  ARTIFACTS_0032,
  ARTIFACTS_0033,
  ARTIFACTS_0034,
  ARTIFACTS_0035,
  ARTIFACTS_0036,
  ARTIFACTS_0037,
  ARTIFACTS_0038,
);
const PENDING_FROM_0033 = [
  "0033_abnormal_ironclad",
  "0034_powerful_dracula",
  "0035_flashy_scourge",
  "0036_keen_charles_xavier",
  "0037_yellow_azazel",
  "0038_magical_abomination",
];

describe("buildRepairPlan", () => {
  it("leaves an empty database to bun run db:migrate", () => {
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: [],
      catalog: catalog(),
    });
    expect(plan.state).toBe("fresh");
    expect(plan.steps).toEqual([]);
    expect(plan.blockers).toEqual([]);
    expect(plan.notes).toEqual([expect.stringContaining("bun run db:migrate")]);
    expect(plan.notes[0]).not.toContain("db:push");
  });

  it("refuses a database that has history rows but no organizations table", () => {
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(MIGRATIONS_LOADED, [0]),
      catalog: catalog(),
    });
    expect(plan.state).toBe("unknown");
    expect(plan.steps).toEqual([]);
    expect(plan.blockers).toHaveLength(1);
  });

  it("applies the skipped 0030..0032 on a database that recorded 0029, 0033 and 0034, then records them", () => {
    const rows = history(
      MIGRATIONS_LOADED,
      EVERY.filter((idx) => idx <= 29 || idx >= 33),
    );
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows,
      catalog: catalog(AFTER_0029, ARTIFACTS_0033, ARTIFACTS_0034),
    });

    expect(plan.state).toBe("legacy");
    expect(plan.blockers).toEqual([]);
    expect(plan.pending).toEqual([]);

    // Nothing of the three migrations ran, so every statement runs, verbatim and in file order.
    const sql = sqlSteps(plan);
    expect(sql.map((step) => step.sql)).toEqual(
      MIGRATIONS_LOADED.slice(30, 33).flatMap((m) => m.statements),
    );
    const heads = sql.map((step) => head(step.sql));
    expect(heads).toContain(
      'ALTER TABLE "whatsapp_outbox" ADD COLUMN "claimed_at" timestamp;',
    );
    expect(heads).toContain(
      'ALTER TABLE "chat_messages" ADD COLUMN "client_msg_id" text;',
    );
    expect(heads).toContain(
      'CREATE INDEX "pos_sales_org_sale_date_idx" ON "pos_sales" USING btree ("org_id","sale_date");',
    );
    expect(heads).toContain(
      'ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_org_fk" FOREIGN KEY ("parent_id","org_id") REFERENCES "public"."tasks"("id","org_id") ON DELETE restrict ON UPDATE no action;',
    );
    // Each old FK goes before its restrict replacement.
    expect(
      heads.indexOf(
        'ALTER TABLE "accounts" DROP CONSTRAINT "accounts_parent_org_fk";',
      ),
    ).toBeLessThan(
      heads.findIndex((h) =>
        h.startsWith(
          'ALTER TABLE "accounts" ADD CONSTRAINT "accounts_parent_org_fk"',
        ),
      ),
    );
    // 0030 carries seven backfill/cleanup statements; they touch rows.
    expect(sql.filter((step) => step.data)).toHaveLength(7);

    expect(recordSteps(plan)).toEqual([
      {
        kind: "record",
        idx: 30,
        tag: "0030_sturdy_jasper_sitwell",
        createdAt: 1792700013000,
        hash: MIGRATIONS_LOADED[30].hash,
      },
      {
        kind: "record",
        idx: 31,
        tag: "0031_mean_kinsey_walden",
        createdAt: 1792700014000,
        hash: MIGRATIONS_LOADED[31].hash,
      },
      {
        kind: "record",
        idx: 32,
        tag: "0032_soft_the_fury",
        createdAt: 1792700015000,
        hash: MIGRATIONS_LOADED[32].hash,
      },
    ]);
  });

  it("plans nothing on an already repaired database", () => {
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(MIGRATIONS_LOADED, EVERY),
      catalog: COMPLETE,
    });
    expect(plan.steps).toEqual([]);
    expect(plan.blockers).toEqual([]);
    expect(plan.pending).toEqual([]);
  });

  it("runs only what is missing when 0030..0032 were partly applied", () => {
    // Someone added claimed_at and client_msg_id by hand; everything else of 0030..0032 is absent.
    const partly = catalog(
      AFTER_0029,
      { columns: { "whatsapp_outbox.claimed_at": false } },
      ARTIFACTS_0031,
    );
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(
        MIGRATIONS_LOADED,
        EVERY.filter((idx) => idx <= 29 || idx >= 33),
      ),
      catalog: partly,
    });
    expect(plan.blockers).toEqual([]);
    const sql = sqlSteps(plan);
    expect(sql.map((step) => step.idx)).not.toContain(31);
    expect(heads(sql)).not.toContain(
      'ALTER TABLE "whatsapp_outbox" ADD COLUMN "claimed_at" timestamp;',
    );
    expect(heads(sql)).toContain(
      'ALTER TABLE "pos_sales" ADD COLUMN "sale_date" date;',
    );
    expect(heads(sql)).toContain(
      'CREATE INDEX "pos_sales_org_sale_date_idx" ON "pos_sales" USING btree ("org_id","sale_date");',
    );
    expect(recordSteps(plan).map((step) => step.idx)).toEqual([30, 31, 32]);
  });

  it("leaves a database that only lags behind to bun run db:migrate", () => {
    // Everything up to 0028 ran; 0029 and later are simply not applied yet.
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(
        MIGRATIONS_LOADED,
        EVERY.filter((idx) => idx <= 28),
      ),
      catalog: catalog({
        tables: ["organizations"],
        constraints: { tasks_daily_date_required: null },
        indexes: ["tasks_org_project_daily_title_unique"],
      }),
    });
    expect(plan.steps).toEqual([]);
    expect(plan.blockers).toEqual([]);
    expect(plan.pending).toEqual(MIGRATIONS_LOADED.slice(29).map((m) => m.tag));
  });

  it("moves history rows that carry the pre-repair when of 0030..0032 to the repaired when", () => {
    const rows = history(
      MIGRATIONS_LOADED,
      EVERY.filter((idx) => idx <= 29),
    );
    for (const [i, createdAt] of [
      1792540813752, 1792541732802, 1792544415371,
    ].entries()) {
      // The row was written on another OS, so its hash may come from the other line ending.
      const text = MIGRATIONS_LOADED[30 + i].statements
        .join("--> statement-breakpoint")
        .replace(/\r\n/g, "\n");
      rows.push({
        id: rows.length + 1,
        hash: computeMigrationHash(text),
        createdAt,
      });
    }
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows,
      catalog: catalog(
        AFTER_0029,
        ARTIFACTS_0030,
        ARTIFACTS_0031,
        ARTIFACTS_0032,
      ),
    });
    expect(plan.blockers).toEqual([]);
    expect(sqlSteps(plan)).toEqual([]);
    expect(plan.steps).toEqual([
      {
        kind: "retime",
        rowId: 31,
        idx: 30,
        tag: "0030_sturdy_jasper_sitwell",
        from: 1792540813752,
        to: 1792700013000,
      },
      {
        kind: "retime",
        rowId: 32,
        idx: 31,
        tag: "0031_mean_kinsey_walden",
        from: 1792541732802,
        to: 1792700014000,
      },
      {
        kind: "retime",
        rowId: 33,
        idx: 32,
        tag: "0032_soft_the_fury",
        from: 1792544415371,
        to: 1792700015000,
      },
    ]);
    expect(plan.pending).toEqual(PENDING_FROM_0033);
  });

  it("refuses a row with a pre-repair when whose hash is not the migration it claims", () => {
    const rows = history(
      MIGRATIONS_LOADED,
      EVERY.filter((idx) => idx <= 29),
    );
    rows.push({
      id: 30,
      hash: "not-the-hash-of-0030",
      createdAt: 1792540813752,
    });
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows,
      catalog: COMPLETE,
    });
    expect(plan.steps).toEqual([]);
    expect(plan.blockers).toEqual([expect.stringContaining("#30")]);
  });

  it("refuses when a later migration is recorded but an earlier one is not", () => {
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(
        MIGRATIONS_LOADED,
        EVERY.filter((idx) => idx !== 26),
      ),
      catalog: COMPLETE,
    });
    expect(plan.steps).toEqual([]);
    expect(plan.blockers).toEqual([
      expect.stringContaining(
        "0027_tenant_composite_fks2 is recorded but 0026_fk_target_keys is not",
      ),
    ]);
  });

  it("refuses a history that is newer than the journal", () => {
    const rows = history(MIGRATIONS_LOADED, EVERY);
    // One millisecond past the newest migration: a created_at at or below it
    // belongs to a journal entry and is not newer than the journal.
    const newer = MIGRATIONS_LOADED.at(-1)!.when + 1;
    rows.push({ id: 99, hash: "x", createdAt: newer });
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows,
      catalog: COMPLETE,
    });
    expect(plan.steps).toEqual([]);
    expect(plan.blockers).toEqual([expect.stringContaining(String(newer))]);
  });

  it("records the whole journal for a db:push database whose schema is complete, without running SQL", () => {
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: [],
      catalog: COMPLETE,
    });
    expect(plan.state).toBe("push");
    expect(plan.blockers).toEqual([]);
    expect(plan.pending).toEqual([]);
    expect(sqlSteps(plan)).toEqual([]);
    expect(recordSteps(plan).map((step) => step.idx)).toEqual(EVERY);
    // Drizzle reads the newest created_at, so the last row must be the latest migration.
    const latest = MIGRATIONS_LOADED.at(-1)!;
    expect(recordSteps(plan).at(-1)).toMatchObject({
      idx: latest.idx,
      createdAt: latest.when,
    });
  });

  it("reconciles missing statements on a partial 0037 database instead of wedging db:migrate (H9)", () => {
    const partial = catalog(
      AFTER_0029,
      ARTIFACTS_0030,
      ARTIFACTS_0031,
      ARTIFACTS_0032,
      ARTIFACTS_0033,
      ARTIFACTS_0034,
      ARTIFACTS_0035,
      ARTIFACTS_0036,
      { ...ARTIFACTS_0037, enumValues: ["attendance_status.wfa"] },
    );
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(
        MIGRATIONS_LOADED,
        EVERY.filter((idx) => idx <= 36),
      ),
      catalog: partial,
    });
    expect(plan.blockers).toEqual([]);
    expect(heads(sqlSteps(plan))).toEqual([
      `ALTER TYPE "public"."leave_type" ADD VALUE IF NOT EXISTS 'wfa';`,
    ]);
    expect(recordSteps(plan).map((s) => s.idx)).toEqual([37]);
    expect(plan.pending).toEqual(["0038_magical_abomination"]);
  });

  it("detects stale CHECK constraint definitions by expression, not name alone (M10)", () => {
    const staleCheck = catalog(
      AFTER_0029,
      ARTIFACTS_0030,
      ARTIFACTS_0031,
      ARTIFACTS_0032,
      ARTIFACTS_0033,
      ARTIFACTS_0034,
      ARTIFACTS_0035,
      ARTIFACTS_0036,
      ARTIFACTS_0037,
      {
        checkDefs: {
          // Stale 0029 check without upper bound <= 9007199254740991
          employees_base_salary_check: "CHECK ((base_salary >= 0))",
        },
      },
    );
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(
        MIGRATIONS_LOADED,
        EVERY.filter((idx) => idx <= 36),
      ),
      catalog: staleCheck,
    });
    expect(plan.blockers).toEqual([]);
    expect(heads(sqlSteps(plan))).toEqual([
      `ALTER TABLE "employees" DROP CONSTRAINT "employees_base_salary_check";`,
      `ALTER TABLE "employees" ADD CONSTRAINT "employees_base_salary_check" CHECK (base_salary >= 0 AND base_salary <= 9007199254740991);`,
    ]);
    expect(recordSteps(plan).map((s) => s.idx)).toEqual([37]);
  });

  it("runs pre-constraint dedupe cleanup before missing 0038 employee/shift/canteen constraints on partial 0038 DBs", () => {
    const partial0038: Shape = {
      ...ARTIFACTS_0038,
      constraints: Object.fromEntries(
        Object.entries(ARTIFACTS_0038.constraints ?? {}).filter(
          ([k]) => k !== "employee_shifts_org_emp_date_unique",
        ),
      ),
      indexes: (ARTIFACTS_0038.indexes ?? []).filter(
        (i) =>
          i !== "employees_org_no_lower_unique" &&
          i !== "canteen_claims_org_emp_date_active_unique",
      ),
    };
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(
        MIGRATIONS_LOADED,
        EVERY.filter((idx) => idx <= 37),
      ),
      catalog: catalog(
        AFTER_0029,
        ARTIFACTS_0030,
        ARTIFACTS_0031,
        ARTIFACTS_0032,
        ARTIFACTS_0033,
        ARTIFACTS_0034,
        ARTIFACTS_0035,
        ARTIFACTS_0036,
        ARTIFACTS_0037,
        partial0038,
      ),
    });
    expect(plan.blockers).toEqual([]);
    const sqlHeads = heads(sqlSteps(plan));
    const empCleanupIdx = sqlHeads.findIndex((h) =>
      h.startsWith('UPDATE "employees" e SET "employee_no"'),
    );
    const empIdx = sqlHeads.findIndex((h) =>
      h.startsWith('CREATE UNIQUE INDEX "employees_org_no_lower_unique"'),
    );
    expect(empCleanupIdx).toBeGreaterThanOrEqual(0);
    expect(empIdx).toBeGreaterThan(empCleanupIdx);

    const shiftCleanupIdx = sqlHeads.findIndex((h) =>
      h.startsWith('DELETE FROM "employee_shifts" es WHERE EXISTS'),
    );
    const shiftUniqueIdx = sqlHeads.findIndex((h) =>
      h.startsWith(
        'ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_org_emp_date_unique"',
      ),
    );
    expect(shiftCleanupIdx).toBeGreaterThanOrEqual(0);
    expect(shiftUniqueIdx).toBeGreaterThan(shiftCleanupIdx);

    const canteenCleanupIdx = sqlHeads.findIndex((h) =>
      h.startsWith('UPDATE "canteen_claims" cc SET "is_active" = false'),
    );
    const canteenUniqueIdx = sqlHeads.findIndex((h) =>
      h.startsWith(
        'CREATE UNIQUE INDEX "canteen_claims_org_emp_date_active_unique"',
      ),
    );
    expect(canteenCleanupIdx).toBeGreaterThanOrEqual(0);
    expect(canteenUniqueIdx).toBeGreaterThan(canteenCleanupIdx);

    expect(recordSteps(plan).map((s) => s.idx)).toEqual([38]);
    expect(plan.pending).toEqual([]);
  });

  it("skips 0038 employee disambiguation UPDATE when employees_org_no_lower_unique is already present", () => {
    const onlyShiftMissing: Shape = {
      ...ARTIFACTS_0038,
      constraints: Object.fromEntries(
        Object.entries(ARTIFACTS_0038.constraints ?? {}).filter(
          ([k]) => k !== "employee_shifts_org_emp_date_unique",
        ),
      ),
    };
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(
        MIGRATIONS_LOADED,
        EVERY.filter((idx) => idx <= 37),
      ),
      catalog: catalog(
        AFTER_0029,
        ARTIFACTS_0030,
        ARTIFACTS_0031,
        ARTIFACTS_0032,
        ARTIFACTS_0033,
        ARTIFACTS_0034,
        ARTIFACTS_0035,
        ARTIFACTS_0036,
        ARTIFACTS_0037,
        onlyShiftMissing,
      ),
    });
    expect(plan.blockers).toEqual([]);
    const sqlHeads = heads(sqlSteps(plan));
    expect(sqlHeads).toHaveLength(2);
    expect(sqlHeads[0]).toMatch(
      /^DELETE FROM "employee_shifts" es WHERE EXISTS/,
    );
    expect(sqlHeads[1]).toMatch(
      /^ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_org_emp_date_unique"/,
    );
    expect(recordSteps(plan).map((s) => s.idx)).toEqual([38]);
    expect(plan.pending).toEqual([]);
  });

  it("records a db:push database only up to the last migration its schema shows", () => {
    // Pushed at the 0032 schema: 0033 onward are not there yet.
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: [],
      catalog: catalog(
        AFTER_0029,
        ARTIFACTS_0030,
        ARTIFACTS_0031,
        ARTIFACTS_0032,
      ),
    });
    expect(plan.blockers).toEqual([]);
    expect(sqlSteps(plan)).toEqual([]);
    expect(recordSteps(plan).map((step) => step.idx)).toEqual(
      EVERY.filter((idx) => idx <= 32),
    );
    expect(plan.pending).toEqual(PENDING_FROM_0033);
  });

  it("applies what a db:push made before 0030 lacks, then records the history", () => {
    // Pushed at the 0029 schema.
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: [],
      catalog: catalog(AFTER_0029),
    });
    expect(plan.state).toBe("push");
    expect(plan.blockers).toEqual([]);
    expect(sqlSteps(plan).map((step) => step.sql)).toEqual(
      MIGRATIONS_LOADED.slice(30, 33).flatMap((m) => m.statements),
    );
    expect(recordSteps(plan).map((step) => step.idx)).toEqual(
      EVERY.filter((idx) => idx <= 32),
    );
    expect(plan.pending).toEqual(PENDING_FROM_0033);
  });

  it("refuses a db:push database whose schema predates 0029", () => {
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: [],
      catalog: catalog({ ...AFTER_0029, indexes: [] }),
    });
    expect(plan.state).toBe("push");
    expect(plan.steps).toEqual([]);
    expect(plan.blockers).toEqual([expect.stringContaining("bun run db:push")]);
  });

  it("runs 0015 for a database stuck at 0013 and records 0014 and 0015", () => {
    // 0014 aborted and rolled back: no CHECK, the 0012 index is still there.
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(
        MIGRATIONS_LOADED,
        EVERY.filter((idx) => idx <= 13),
      ),
      catalog: catalog({ ...AFTER_0029, constraints: fkRules("n") }),
    });
    expect(plan.blockers).toEqual([]);
    expect(sqlSteps(plan).map((step) => step.sql)).toEqual(
      MIGRATIONS_LOADED[15].statements,
    );
    expect(recordSteps(plan).map((step) => [step.idx, step.createdAt])).toEqual(
      [
        [14, 1792418832067],
        [15, 1792500000000],
      ],
    );
    expect(plan.pending[0]).toBe("0016_magical_jimmy_woo");
    expect(plan.pending).toEqual(MIGRATIONS_LOADED.slice(16).map((m) => m.tag));
  });

  it("runs 0015 once and records it once when 0014 is recorded but its end state is gone", () => {
    const plan = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: history(
        MIGRATIONS_LOADED,
        EVERY.filter((idx) => idx <= 14),
      ),
      catalog: catalog({ ...AFTER_0029, constraints: fkRules("n") }),
    });
    expect(plan.blockers).toEqual([]);
    expect(sqlSteps(plan).map((step) => step.sql)).toEqual(
      MIGRATIONS_LOADED[15].statements,
    );
    expect(recordSteps(plan).map((step) => [step.idx, step.createdAt])).toEqual(
      [[15, 1792500000000]],
    );
    expect(plan.pending[0]).toBe("0016_magical_jimmy_woo");
  });

  it("plans nothing when run again on the result of its own plan", () => {
    const first = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: [],
      catalog: catalog(AFTER_0029),
    });
    const second = buildRepairPlan({
      migrations: MIGRATIONS_LOADED,
      rows: recordSteps(first).map((step, i) => ({
        id: i + 1,
        hash: step.hash,
        createdAt: step.createdAt,
      })),
      catalog: catalog(
        AFTER_0029,
        ARTIFACTS_0030,
        ARTIFACTS_0031,
        ARTIFACTS_0032,
      ),
    });
    expect(second.steps).toEqual([]);
    expect(second.blockers).toEqual([]);
    expect(second.pending).toEqual(PENDING_FROM_0033);
  });
});

function heads(sql: SqlStep[]): string[] {
  return sql.map((step) => head(step.sql));
}
