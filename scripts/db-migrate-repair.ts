/**
 * db-migrate-repair: repairs the Drizzle migration history of databases that
 * `bun run db:migrate` can no longer bring up to date on its own. See
 * docs/infra-deploy.md section 4.
 *
 *   bun run db:migrate:repair              # dry run (default), prints the plan
 *   bun run db:migrate:repair -- --apply   # apply the plan in one transaction
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readMigrationFiles } from "drizzle-orm/migrator";
import postgres, { type Sql } from "postgres";

export interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

export interface Journal {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

/** One journal entry together with its SQL file, as Drizzle reads it. */
export interface Migration {
  idx: number;
  tag: string;
  when: number;
  /** SHA-256 of the SQL file text; the value Drizzle stores in its history table. */
  hash: string;
  /** SQL file split at `--> statement-breakpoint`, chunks are executed verbatim. */
  statements: string[];
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, "..");
export const MIGRATIONS_FOLDER = join(REPO_ROOT, "drizzle");

/**
 * Lists everything wrong with a journal for Drizzle's migrator. An empty
 * result means the journal is usable.
 *
 * Drizzle applies a migration only when its `when` is greater than the
 * `created_at` of the last history row, so a `when` that is smaller than the
 * previous entry's is skipped forever on every database that already ran that
 * previous entry.
 */
export function validateJournalMonotonicity(journal: Journal): string[] {
  const problems: string[] = [];
  journal.entries.forEach((entry, position) => {
    const label = entry.tag || `entry ${position}`;
    if (entry.idx !== position) {
      problems.push(
        `${label}: idx ${entry.idx} is not its journal position ${position}`,
      );
    }
    if (!Number.isSafeInteger(entry.when)) {
      problems.push(`${label}: when ${entry.when} is not an integer`);
    } else if (
      position > 0 &&
      entry.when <= journal.entries[position - 1].when
    ) {
      problems.push(
        `${label}: when ${entry.when} is not greater than the previous entry's ${journal.entries[position - 1].when}`,
      );
    }
    const expected = String(position).padStart(4, "0");
    if (!entry.tag?.startsWith(`${expected}_`)) {
      problems.push(`${label}: tag does not start with ${expected}_`);
    }
  });
  return problems;
}

/** Same digest as Drizzle's `readMigrationFiles`: SHA-256 of the SQL file text. */
export function computeMigrationHash(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

/**
 * Reads the journal and every SQL file through Drizzle's own reader. Throws
 * when the journal is not usable.
 */
export function loadMigrations(
  migrationsFolder: string = MIGRATIONS_FOLDER,
): Migration[] {
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as Journal;
  const problems = validateJournalMonotonicity(journal);
  if (problems.length > 0) {
    throw new Error(
      `${join(migrationsFolder, "meta", "_journal.json")} is not usable:\n  ${problems.join("\n  ")}`,
    );
  }
  const files = readMigrationFiles({ migrationsFolder });
  return journal.entries.map((entry, position) => ({
    idx: entry.idx,
    tag: entry.tag,
    when: entry.when,
    hash: files[position].hash,
    statements: files[position].sql,
  }));
}

// ---------------------------------------------------------------------------
// Planning. Everything below is pure: it reads the migration files, the
// history rows and a catalog snapshot, and returns steps. Nothing here talks
// to PostgreSQL.

/** FK actions as PostgreSQL stores them in pg_constraint.confdeltype / confupdtype. */
export interface ForeignKeyRule {
  onDelete: string;
  onUpdate: string;
}

/** What exists in schema `public` right now. */
export interface SchemaCatalog {
  tables: Set<string>;
  /** `"table.column"` -> NOT NULL. */
  columns: Map<string, boolean>;
  /** Constraint name -> FK rule, or null when the constraint is not a foreign key. */
  constraints: Map<string, ForeignKeyRule | null>;
  /** CHECK constraint name -> pg_get_constraintdef(oid). Undefined only in legacy mocks. */
  checkDefs?: Map<string, string>;
  indexes: Set<string>;
  /** Enum types. */
  types: Set<string>;
  /** `"enum_type.value"` labels present in `pg_enum`. */
  enumValues?: Set<string>;
  /** Installed extensions in `pg_extension` (e.g. `btree_gist`). */
  extensions?: Set<string>;
}

/** One row of drizzle.__drizzle_migrations. */
export interface MigrationRow {
  id: number;
  hash: string;
  createdAt: number;
}

export type RepairStep =
  /** Run one statement of a migration, exactly as Drizzle would. */
  | {
      kind: "sql";
      idx: number;
      tag: string;
      /** Position of the statement in the migration file. */
      statement: number;
      sql: string;
      /** True when the statement changes rows (UPDATE / DELETE / INSERT). */
      data: boolean;
    }
  /** Insert a history row, as Drizzle does after applying a migration. */
  | {
      kind: "record";
      idx: number;
      tag: string;
      createdAt: number;
      hash: string;
    }
  /** Move a history row from a `when` that no longer exists to the current one. */
  | {
      kind: "retime";
      rowId: number;
      idx: number;
      tag: string;
      from: number;
      to: number;
    };

export interface RepairPlan {
  /**
   * fresh: no tables, no history. push: tables, no history.
   * legacy: history rows exist. unknown: tables are missing but rows exist.
   */
  state: "fresh" | "push" | "legacy" | "unknown";
  /** In execution order. Empty means there is nothing to repair. */
  steps: RepairStep[];
  /** Migrations left without a history row; `bun run db:migrate` applies them. */
  pending: string[];
  notes: string[];
  /** Non-empty: the script must not apply anything. */
  blockers: string[];
}

export interface RepairInput {
  migrations: Migration[];
  rows: MigrationRow[];
  catalog: SchemaCatalog;
}

/**
 * Migrations this script applies statement by statement: their SQL has no
 * IF EXISTS / IF NOT EXISTS guards, so each statement runs only when the
 * catalog does not show its effect yet.
 */
/**
 * Migrations this script always reconciles statement by statement (issue #23).
 */
const STATEMENT_LEVEL = new Set([30, 31, 32]);

/**
 * Unrecorded migrations with unguarded CREATE TYPE / CREATE TABLE / ADD COLUMN
 * statements: if partially applied, `db:migrate` would crash on duplicates, so
 * we reconcile the missing statements when any unique artifact already exists
 * while leaving completely unapplied migrations pending for `db:migrate` (H9).
 */
const PARTIAL_STATEMENT_LEVEL = new Set([37, 38]);

type Effect =
  | { kind: "column"; table: string; column: string }
  | { kind: "not-null"; table: string; column: string }
  | {
      kind: "add-constraint";
      table: string;
      name: string;
      rule: ForeignKeyRule | null;
      checkExpr?: string | null;
    }
  | { kind: "drop-constraint"; table: string; name: string }
  | { kind: "index"; name: string; table?: string; unique?: boolean }
  | { kind: "drop-index"; name: string }
  | { kind: "table"; name: string }
  | { kind: "type"; name: string }
  | { kind: "enum-value"; type: string; value: string }
  | { kind: "extension"; name: string }
  /** Changes rows, so the catalog cannot tell whether it already ran (unless guarded by a constraint in the same migration). */
  | { kind: "data"; guardTable?: string };

const FK_ACTIONS: Record<string, string> = {
  "no action": "a",
  restrict: "r",
  cascade: "c",
  "set null": "n",
  "set default": "d",
};

/** First line of a statement chunk that is neither blank nor a `--` comment. */
function firstSqlLine(statement: string): string {
  for (const raw of statement.split(/\r?\n/)) {
    const line = raw.trim();
    if (line !== "" && !line.startsWith("--")) return line;
  }
  return "";
}

/** ON DELETE / ON UPDATE of an ADD CONSTRAINT ... FOREIGN KEY statement; an absent clause is no action. */
function fkRule(statement: string): ForeignKeyRule {
  const action = (clause: string) => {
    const match = new RegExp(
      `\\b${clause} (no action|restrict|cascade|set null|set default)`,
      "i",
    ).exec(statement)?.[1];
    return match ? FK_ACTIONS[match.toLowerCase()] : "a";
  };
  return { onDelete: action("ON DELETE"), onUpdate: action("ON UPDATE") };
}

/** Normalize a PostgreSQL CHECK constraint expression for structural comparison (M10). */
export function normalizeCheckExpr(raw: string): string {
  let s = raw.trim().replace(/;+$/, "").trim();
  if (/^check\b/i.test(s)) {
    s = s.replace(/^check\b/i, "").trim();
  }
  // Normalize PG's `col = ANY (ARRAY['a'::text, 'b'::text])` to `col in ('a', 'b')`.
  s = s.replace(/=\s*ANY\s*\(\s*ARRAY\s*\[([^\]]+)\]\s*\)/gi, "in ($1)");
  // Strip explicit PG type casts like `::bigint`, `::text`, `::integer`, `::character varying`.
  s = s.replace(/::[a-z_][a-z0-9_]*(?:\s+[a-z_][a-z0-9_]*)*/gi, "");
  // PG quotes bigint literals like `'9007199254740991'`.
  s = s.replace(/'(-?\d+)'/g, "$1");
  // Drop parentheses and normalize whitespace/casing for comparison.
  s = s.replace(/[()]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return s;
}

/** Extract CHECK expression from `ALTER TABLE ... ADD CONSTRAINT ... CHECK (...)`. */
function extractCheckExpr(statement: string): string | null {
  const match = /\bCHECK\s*\(([\s\S]+)\)\s*;?\s*$/i.exec(statement.trim());
  return match ? normalizeCheckExpr(match[1]) : null;
}

const OBJECT = '"([^"]+)"';
/** Statement prefix -> the effect it has, built from the statement and its quoted names. */
const EFFECTS: [RegExp, (statement: string, ...groups: string[]) => Effect][] =
  [
    [
      new RegExp(
        `^ALTER TABLE ${OBJECT} ADD COLUMN (?:IF NOT EXISTS )?${OBJECT}`,
      ),
      (_statement, table, column) => ({ kind: "column", table, column }),
    ],
    [
      new RegExp(`^ALTER TABLE ${OBJECT} ALTER COLUMN ${OBJECT} SET NOT NULL`),
      (_statement, table, column) => ({ kind: "not-null", table, column }),
    ],
    [
      new RegExp(`^ALTER TABLE ${OBJECT} ADD CONSTRAINT ${OBJECT}`),
      (statement, table, name) => ({
        kind: "add-constraint",
        table,
        name,
        rule: /\bFOREIGN KEY\b/i.test(statement) ? fkRule(statement) : null,
        checkExpr: /\bCHECK\s*\(/i.test(statement)
          ? extractCheckExpr(statement)
          : null,
      }),
    ],
    [
      new RegExp(
        `^ALTER TABLE ${OBJECT} DROP CONSTRAINT (?:IF EXISTS )?${OBJECT}`,
      ),
      (_statement, table, name) => ({ kind: "drop-constraint", table, name }),
    ],
    [
      /^CREATE (UNIQUE )?INDEX (?:IF NOT EXISTS )?"([^"]+)"(?:\s+ON\s+(?:"[^"]+"\.)?"([^"]+)")?/,
      (_statement, unique, name, table) => ({
        kind: "index",
        name,
        table: table || undefined,
        unique: Boolean(unique),
      }),
    ],
    [
      /^DROP INDEX (?:IF EXISTS )?"([^"]+)"/,
      (_statement, name) => ({ kind: "drop-index", name }),
    ],
    [
      /^CREATE TABLE (?:IF NOT EXISTS )?"([^"]+)"/,
      (_statement, name) => ({ kind: "table", name }),
    ],
    [
      /^CREATE TYPE "[^"]+"\."([^"]+)"/,
      (_statement, name) => ({ kind: "type", name }),
    ],
    [
      /^ALTER TYPE (?:"[^"]+"\.)?"([^"]+)" ADD VALUE (?:IF NOT EXISTS )?'([^']+)'/,
      (_statement, type, value) => ({ kind: "enum-value", type, value }),
    ],
    [
      /^CREATE EXTENSION (?:IF NOT EXISTS )?"?([a-z0-9_]+)"?/i,
      (_statement, name) => ({ kind: "extension", name: name.toLowerCase() }),
    ],
  ];

const DEFENSIVE_CLEANUP_RES = [
  // Orphan-nulling / soft-deactivation before FK, exclusion, or partial unique index:
  /^UPDATE "([^"]+)"(?:\s+[a-z_][a-z0-9_]*)?\s+SET\s+"[^"]+"\s*=\s*(?:NULL|false)\b/i,
  // Case-collision disambiguation before unique expression index (e.g. employees_org_no_lower_unique):
  /^UPDATE "([^"]+)"(?:\s+[a-z_][a-z0-9_]*)?\s+SET\s+"[^"]+"\s*=.*\bWHERE\s+EXISTS\s*\(/i,
  // Duplicate-row pruning before UNIQUE constraint (e.g. employee_shifts_org_emp_date_unique):
  /^DELETE\s+FROM\s+"([^"]+)"(?:\s+[a-z_][a-z0-9_]*)?\s+WHERE\s+EXISTS\s*\(/i,
];

/** What one statement leaves behind, or null when the statement is not understood. */
function parseEffect(statement: string): Effect | null {
  const line = firstSqlLine(statement);
  for (const [pattern, effect] of EFFECTS) {
    const match = pattern.exec(line);
    if (match) return effect(statement, ...(match.slice(1) as string[]));
  }
  for (const pattern of DEFENSIVE_CLEANUP_RES) {
    const defensive = pattern.exec(line);
    if (defensive) return { kind: "data", guardTable: defensive[1] };
  }
  return /^(UPDATE|DELETE|INSERT)\b/i.test(line) ? { kind: "data" } : null;
}

function isConstraintSatisfied(
  effect: Extract<Effect, { kind: "add-constraint" }>,
  catalog: SchemaCatalog,
): boolean {
  const actual = catalog.constraints.get(effect.name);
  if (actual === undefined) return false;
  if (effect.rule !== null) {
    if (
      actual?.onDelete !== effect.rule.onDelete ||
      actual?.onUpdate !== effect.rule.onUpdate
    ) {
      return false;
    }
  }
  if (effect.checkExpr && catalog.checkDefs !== undefined) {
    const actualCheck = catalog.checkDefs.get(effect.name);
    if (!actualCheck) return false;
    if (normalizeCheckExpr(actualCheck) !== effect.checkExpr) return false;
  }
  return true;
}

/**
 * True when a later migration already supersedes an earlier constraint (drops
 * it or replaces its FK/CHECK definition) and that later migration's catalog
 * state is already present. Prevents repairing an already-current db:push
 * database from reverting a newer constraint back to an older migration's form.
 */
function isSupersededByLater(
  effect: Extract<Effect, { kind: "add-constraint" }>,
  laterEffects: readonly (Effect | null)[][],
  catalog: SchemaCatalog,
): boolean {
  for (const mEffects of laterEffects) {
    const droppedIdx = mEffects.findIndex(
      (e) => e?.kind === "drop-constraint" && e.name === effect.name,
    );
    if (droppedIdx === -1) continue;
    const reAdd = mEffects.find(
      (e, idx): e is Extract<Effect, { kind: "add-constraint" }> =>
        idx > droppedIdx &&
        e?.kind === "add-constraint" &&
        e.name === effect.name,
    );
    if (reAdd) {
      if (isConstraintSatisfied(reAdd, catalog)) return true;
    } else if (!catalog.constraints.has(effect.name)) {
      // Dropped without same-name re-add (e.g. single-col FK replaced by composite FK).
      // Only treat as superseded when the later migration's replacement on the same table is present.
      const replacement = mEffects.some(
        (e) =>
          e?.kind === "add-constraint" &&
          e.table === effect.table &&
          isConstraintSatisfied(e, catalog),
      );
      if (replacement) return true;
    }
  }
  return false;
}

/**
 * Whether the catalog already shows the effect. `effects` is the whole
 * migration: a constraint that the migration drops and re-adds under the same
 * name counts as dropped when the existing one already matches the new one.
 */
function isSatisfied(
  effect: Effect,
  effects: (Effect | null)[],
  position: number,
  catalog: SchemaCatalog,
  laterEffects: readonly (Effect | null)[][] = [],
): boolean {
  switch (effect.kind) {
    case "column":
      return catalog.columns.has(`${effect.table}.${effect.column}`);
    case "not-null":
      return catalog.columns.get(`${effect.table}.${effect.column}`) === true;
    case "add-constraint": {
      if (isConstraintSatisfied(effect, catalog)) return true;
      if (isSupersededByLater(effect, laterEffects, catalog)) return true;
      return false;
    }
    case "drop-constraint": {
      const reAdd = effects.findIndex(
        (other, at) =>
          at > position &&
          other?.kind === "add-constraint" &&
          other.name === effect.name,
      );
      return (
        !catalog.constraints.has(effect.name) ||
        (reAdd !== -1 &&
          isSatisfied(effects[reAdd]!, effects, reAdd, catalog, laterEffects))
      );
    }
    case "index":
      return catalog.indexes.has(effect.name);
    case "drop-index":
      return !catalog.indexes.has(effect.name);
    case "table":
      return catalog.tables.has(effect.name);
    case "type":
      return catalog.types.has(effect.name);
    case "enum-value":
      return catalog.enumValues?.has(`${effect.type}.${effect.value}`) ?? false;
    case "extension":
      return catalog.extensions === undefined
        ? true
        : catalog.extensions.has(effect.name);
    case "data": {
      if (!effect.guardTable) return false;
      const guards = effects
        .map((other, at) => ({ other, at }))
        .filter(
          ({ other, at }) =>
            at > position &&
            other !== null &&
            ((other.kind === "add-constraint" &&
              other.table === effect.guardTable) ||
              (other.kind === "index" &&
                other.unique &&
                other.table === effect.guardTable)),
        );
      return (
        guards.length > 0 &&
        guards.every(({ other, at }) =>
          isSatisfied(other!, effects, at, catalog, laterEffects),
        )
      );
    }
  }
}

/** Updates the catalog as if the statement had run. */
function applyEffect(effect: Effect, catalog: SchemaCatalog): void {
  switch (effect.kind) {
    case "column":
      catalog.columns.set(`${effect.table}.${effect.column}`, false);
      break;
    case "not-null":
      catalog.columns.set(`${effect.table}.${effect.column}`, true);
      break;
    case "add-constraint":
      catalog.constraints.set(effect.name, effect.rule);
      if (effect.checkExpr && catalog.checkDefs !== undefined) {
        catalog.checkDefs.set(effect.name, `CHECK (${effect.checkExpr})`);
      }
      break;
    case "drop-constraint":
      catalog.constraints.delete(effect.name);
      catalog.checkDefs?.delete(effect.name);
      break;
    case "index":
      catalog.indexes.add(effect.name);
      break;
    case "drop-index":
      catalog.indexes.delete(effect.name);
      break;
    case "table":
      catalog.tables.add(effect.name);
      break;
    case "type":
      catalog.types.add(effect.name);
      break;
    case "enum-value":
      catalog.enumValues?.add(`${effect.type}.${effect.value}`);
      break;
    case "extension":
      catalog.extensions?.add(effect.name);
      break;
    case "data":
      break;
  }
}

/** Effects of every statement of a migration; null marks a statement this script does not understand. */
function parseMigration(migration: Migration): (Effect | null)[] {
  return migration.statements.map(parseEffect);
}

/**
 * Adds the statements of `migration` whose effect the catalog does not show
 * yet, in file order. Returns false when a statement is not understood.
 *
 * The catalog cannot show whether a row-changing statement ran. In the
 * statement-level migrations such a statement is followed by a NOT NULL
 * constraint that can only be in place once it ran, so the statements count
 * as done when every other effect of the migration is visible. A new
 * statement-level migration has to keep that property.
 */
function reconcile(
  migration: Migration,
  effects: (Effect | null)[],
  catalog: SchemaCatalog,
  steps: RepairStep[],
  laterEffects: readonly (Effect | null)[][] = [],
): boolean {
  if (effects.includes(null)) return false;
  const settled = effects.every(
    (effect, at) =>
      effect!.kind === "data" ||
      isSatisfied(effect!, effects, at, catalog, laterEffects),
  );
  effects.forEach((effect, statement) => {
    if (settled) return;
    if (isSatisfied(effect!, effects, statement, catalog, laterEffects)) return;
    steps.push({
      kind: "sql",
      idx: migration.idx,
      tag: migration.tag,
      statement,
      sql: migration.statements[statement],
      data: effect!.kind === "data",
    });
    applyEffect(effect!, catalog);
  });
  return true;
}

/** `when` values 0030..0032 had before the journal was repaired (issue #23). */
const LEGACY_WHEN: ReadonlyMap<number, number> = new Map([
  [30, 1792540813752],
  [31, 1792541732802],
  [32, 1792544415371],
]);

/**
 * 0015 exists to repair a database where 0014 failed, and leaves exactly the
 * end state of 0014 behind. A database without that end state runs 0015 as a
 * whole; the file is written to be re-run (IF EXISTS / IF NOT EXISTS).
 */
const DAILY_DATE = { stuck: 14, repair: 15 };

/**
 * Index 0029 creates and schema.ts still declares, so `bun run db:push`
 * creates it too. A push-bootstrapped database without it was pushed before
 * 0029, and this script does not handle schemas that old.
 */
const PUSH_MILESTONE = {
  idx: 29,
  index: "crm_companies_org_lower_name_unique",
};

/**
 * The migration's hash as Drizzle computes it on any OS. Git converts line
 * endings, so the same file has a different hash on Windows than on Linux.
 */
function hashVariants(migration: Migration): string[] {
  const lf = migration.statements
    .join("--> statement-breakpoint")
    .replace(/\r\n/g, "\n");
  return [lf, lf.replace(/\n/g, "\r\n")].map(computeMigrationHash);
}

/** True for a statement that creates something. Drops and row changes do not. */
function isCreate(effect: Effect | null): boolean {
  return (
    effect !== null &&
    effect.kind !== "data" &&
    !effect.kind.startsWith("drop-")
  );
}

/**
 * True when at least one brand-new (non-drop, non-data, non-re-added) create
 * effect of a migration is already present in `catalog`, indicating a partial
 * application that would wedge `bun run db:migrate`.
 */
function hasAnyPartialArtifact(
  effects: (Effect | null)[],
  catalog: SchemaCatalog,
  laterEffects: readonly (Effect | null)[][] = [],
): boolean {
  const droppedInSame = new Set(
    effects
      .filter(
        (e): e is Extract<Effect, { kind: "drop-constraint" }> =>
          e?.kind === "drop-constraint",
      )
      .map((e) => e.name),
  );
  return effects.some((effect, at) => {
    if (!effect) return false;
    if (
      effect.kind === "table" ||
      effect.kind === "type" ||
      effect.kind === "column" ||
      effect.kind === "index" ||
      effect.kind === "enum-value"
    ) {
      return isSatisfied(effect, effects, at, catalog, laterEffects);
    }
    if (effect.kind === "add-constraint" && !droppedInSame.has(effect.name)) {
      return isSatisfied(effect, effects, at, catalog, laterEffects);
    }
    return false;
  });
}
/** True when everything the migration creates is in the catalog. */
function isComplete(
  effects: (Effect | null)[],
  catalog: SchemaCatalog,
): boolean {
  return (
    effects.some(isCreate) &&
    effects.every(
      (effect, at) =>
        !isCreate(effect) || isSatisfied(effect!, effects, at, catalog),
    )
  );
}

/**
 * True when the catalog alone proves the migration ran: every statement is
 * understood and every effect is visible (unguarded row-changing statements
 * return false from isSatisfied; defensive orphan-nulling UPDATEs before a
 * satisfied FK constraint count as proven).
 */
function isProven(
  effects: (Effect | null)[],
  catalog: SchemaCatalog,
  laterEffects: readonly (Effect | null)[][] = [],
): boolean {
  return (
    effects.length > 0 &&
    effects.every(
      (effect, at) =>
        effect !== null &&
        isSatisfied(effect, effects, at, catalog, laterEffects),
    )
  );
}

function recordStep(migration: Migration): RepairStep {
  return {
    kind: "record",
    idx: migration.idx,
    tag: migration.tag,
    createdAt: migration.when,
    hash: migration.hash,
  };
}

export function buildRepairPlan({
  migrations,
  rows,
  catalog: live,
}: RepairInput): RepairPlan {
  const steps: RepairStep[] = [];
  const pending: string[] = [];
  const notes: string[] = [];
  const blockers: string[] = [];
  const state: RepairPlan["state"] = !live.tables.has("organizations")
    ? rows.length
      ? "unknown"
      : "fresh"
    : rows.length
      ? "legacy"
      : "push";
  // A refused plan carries no steps, so a caller can never apply half of one.
  const refused = (): RepairPlan => ({
    state,
    steps: [],
    pending: [],
    notes,
    blockers,
  });

  if (state === "unknown") {
    blockers.push(
      `${rows.length} history row(s) exist but public.organizations does not. db-migrate-repair does not know this state`,
    );
    return refused();
  }
  if (state === "fresh") {
    notes.push(
      "The database is empty. Run bun run db:migrate to create the schema and migration history from scratch",
    );
    return {
      state,
      steps,
      pending: migrations.map((m) => m.tag),
      notes,
      blockers,
    };
  }
  if (state === "push" && !live.indexes.has(PUSH_MILESTONE.index)) {
    blockers.push(
      `The schema was pushed before migration 0029 (index ${PUSH_MILESTONE.index} is missing). Run bun run db:push to bring the schema up to date, then run the repair again`,
    );
    return refused();
  }
  if (state === "push") {
    notes.push(
      "There are no history rows: bun run db:push created the schema. Migrations are recorded from what the schema shows",
    );
  }

  // Planned statements update this copy, so later statements see earlier ones.
  const catalog: SchemaCatalog = {
    tables: new Set(live.tables),
    columns: new Map(live.columns),
    constraints: new Map(live.constraints),
    checkDefs: live.checkDefs ? new Map(live.checkDefs) : undefined,
    indexes: new Set(live.indexes),
    types: new Set(live.types),
    enumValues: new Set(live.enumValues),
    extensions: live.extensions ? new Set(live.extensions) : undefined,
  };

  // Map every history row to a migration.
  const recorded = new Set<number>();
  const last = migrations.at(-1)!;
  for (const row of rows) {
    const current = migrations.find((m) => m.when === row.createdAt);
    if (current) {
      recorded.add(current.idx);
      continue;
    }
    const stale = migrations.find(
      (m) => LEGACY_WHEN.get(m.idx) === row.createdAt,
    );
    if (stale) {
      if (!hashVariants(stale).includes(row.hash)) {
        blockers.push(
          `History row #${row.id} has the pre-repair created_at of ${stale.tag} (${row.createdAt}) but not its hash, so it is unclear which migration it records. Check the row by hand`,
        );
        return refused();
      }
      // Left as it is, drizzle would apply the migration a second time.
      steps.push({
        kind: "retime",
        rowId: row.id,
        idx: stale.idx,
        tag: stale.tag,
        from: row.createdAt,
        to: stale.when,
      });
      recorded.add(stale.idx);
      continue;
    }
    if (!Number.isFinite(row.createdAt) || row.createdAt > last.when) {
      blockers.push(
        `History row #${row.id} has created_at ${row.createdAt}, which is newer than every migration in this journal (${last.tag}) or not a timestamp. This checkout is behind the database`,
      );
      return refused();
    }
    notes.push(
      `History row #${row.id} has created_at ${row.createdAt}, which matches no migration in this journal. Drizzle ignores it because later rows exist`,
    );
  }

  // Drizzle applies a migration only when its `when` is greater than every
  // recorded `created_at`. The recorded migrations must therefore stay a
  // prefix of the journal: once one is missing, none after it may be recorded.
  const allEffects = migrations.map(parseMigration);
  let open = true;
  let firstPending: Migration | undefined;
  for (let mPos = 0; mPos < migrations.length; mPos++) {
    const migration = migrations[mPos];
    const effects = allEffects[mPos];
    const laterEffects = allEffects.slice(mPos + 1);

    if (recorded.has(migration.idx)) {
      if (
        STATEMENT_LEVEL.has(migration.idx) &&
        !reconcile(migration, effects, catalog, steps, laterEffects)
      ) {
        blockers.push(
          `${migration.tag} has a statement db-migrate-repair cannot check`,
        );
        return refused();
      }
      continue;
    }
    if (!open) {
      pending.push(migration.tag);
      continue;
    }

    if (STATEMENT_LEVEL.has(migration.idx)) {
      if (!reconcile(migration, effects, catalog, steps, laterEffects)) {
        blockers.push(
          `${migration.tag} has a statement db-migrate-repair cannot check`,
        );
        return refused();
      }
      steps.push(recordStep(migration));
      continue;
    }

    if (
      migration.idx === DAILY_DATE.stuck ||
      migration.idx === DAILY_DATE.repair
    ) {
      const repair = migrations[DAILY_DATE.repair];
      const repairEffects = parseMigration(repair);
      if (isComplete(repairEffects, catalog)) {
        steps.push(recordStep(migration));
        continue;
      }
      repair.statements.forEach((sql, statement) =>
        steps.push({
          kind: "sql",
          idx: repair.idx,
          tag: repair.tag,
          statement,
          sql,
          data: repairEffects[statement]?.kind === "data",
        }),
      );
      if (migration.idx === DAILY_DATE.stuck) {
        steps.push(recordStep(migration));
      }
      if (!recorded.has(repair.idx)) steps.push(recordStep(repair));
      recorded.add(repair.idx);
      continue;
    }

    // Before 0029 only the daily-date pair is checked. A pushed schema gets
    // the benefit of the doubt (the 0029 milestone above vouches for it);
    // a migrated one simply has not got that far.
    const applied =
      migration.idx < PUSH_MILESTONE.idx
        ? state === "push"
        : migration.idx === PUSH_MILESTONE.idx
          ? catalog.indexes.has(PUSH_MILESTONE.index)
          : isProven(effects, catalog, laterEffects);
    if (applied) {
      steps.push(recordStep(migration));
      continue;
    }
    if (
      PARTIAL_STATEMENT_LEVEL.has(migration.idx) &&
      hasAnyPartialArtifact(effects, catalog, laterEffects)
    ) {
      if (!reconcile(migration, effects, catalog, steps, laterEffects)) {
        blockers.push(
          `${migration.tag} has a statement db-migrate-repair cannot check`,
        );
        return refused();
      }
      steps.push(recordStep(migration));
      continue;
    }
    open = false;
    firstPending = migration;
    pending.push(migration.tag);
  }

  const later = firstPending
    ? migrations.find(
        (m, at) => at > migrations.indexOf(firstPending) && recorded.has(m.idx),
      )
    : undefined;
  if (firstPending && later) {
    blockers.push(
      `${later.tag} is recorded but ${firstPending.tag} is not, and drizzle never applies a migration behind a recorded one. Fix the history rows by hand`,
    );
    return refused();
  }

  return { state, steps, pending, notes, blockers };
}

// ---------------------------------------------------------------------------
// PostgreSQL. Only the functions below talk to a database.

/** One row of drizzle.__drizzle_migrations, or nothing when the table does not exist. */
export async function loadMigrationRows(sql: Sql): Promise<MigrationRow[]> {
  const [{ present }] =
    await sql`select to_regclass('drizzle.__drizzle_migrations') is not null as present`;
  if (!present) return [];
  const rows =
    await sql`select id, hash, created_at from drizzle.__drizzle_migrations order by id`;
  // A NULL created_at makes drizzle re-run every migration, so keep it
  // unparseable instead of turning it into 0.
  return rows.map((row) => ({
    id: row.id,
    hash: row.hash,
    createdAt: row.created_at === null ? Number.NaN : Number(row.created_at),
  }));
}

/** Everything from schema `public` that the plan looks at. Reads only. */
export async function loadCatalog(sql: Sql): Promise<SchemaCatalog> {
  const tables =
    await sql`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p')`;
  const columns =
    await sql`select c.relname as table_name, a.attname as name, a.attnotnull as not_null from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped where n.nspname = 'public' and c.relkind in ('r', 'p')`;
  const constraints =
    await sql`select con.conname as name, case when con.contype = 'f' then con.confdeltype::text end as on_delete, case when con.contype = 'f' then con.confupdtype::text end as on_update, case when con.contype = 'c' then pg_get_constraintdef(con.oid) end as check_def from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'`;
  const indexes =
    await sql`select indexname as name from pg_indexes where schemaname = 'public'`;
  const types =
    await sql`select t.typname as name from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'public' and t.typtype = 'e'`;
  const enumValues =
    await sql`select t.typname as type_name, e.enumlabel as value from pg_enum e join pg_type t on t.oid = e.enumtypid join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'public'`;
  const extensions = await sql`select extname as name from pg_extension`;
  const checkDefs = new Map<string, string>();
  for (const row of constraints) {
    if (row.check_def) checkDefs.set(row.name, row.check_def);
  }
  return {
    tables: new Set(tables.map((row) => row.name)),
    columns: new Map(
      columns.map((row) => [`${row.table_name}.${row.name}`, row.not_null]),
    ),
    constraints: new Map(
      constraints.map((row) => [
        row.name,
        row.on_delete === null
          ? null
          : { onDelete: row.on_delete, onUpdate: row.on_update },
      ]),
    ),
    checkDefs,
    indexes: new Set(indexes.map((row) => row.name)),
    types: new Set(types.map((row) => row.name)),
    enumValues: new Set(
      enumValues.map((row) => `${row.type_name}.${row.value}`),
    ),
    extensions: new Set(extensions.map((row) => row.name.toLowerCase())),
  };
}

/**
 * Runs the whole plan in one transaction. PostgreSQL rolls back DDL too, so
 * a failing statement leaves the database exactly as it was. Returns, for
 * every `sql` step in order, how many rows it changed.
 */
export async function applyRepairPlan(
  sql: Sql,
  plan: RepairPlan,
): Promise<number[]> {
  const affected: number[] = [];
  if (plan.steps.length === 0) return affected;
  await sql.begin(async (tx) => {
    // Same schema and table Drizzle creates before it writes its history.
    await tx`create schema if not exists "drizzle"`;
    await tx`create table if not exists "drizzle"."__drizzle_migrations" (id serial primary key, hash text not null, created_at bigint)`;
    for (const step of plan.steps) {
      if (step.kind === "sql") {
        try {
          affected.push((await tx.unsafe(step.sql)).count);
        } catch (error) {
          // Name the statement and keep the PostgreSQL detail, which says
          // which row blocks a constraint.
          const cause = error as Error & { detail?: string; hint?: string };
          const explain = [cause.detail, cause.hint].filter(Boolean).join(" ");
          throw new Error(
            `${step.tag} statement ${step.statement + 1} failed: ${cause.message}${explain ? ` (${explain})` : ""}\n    ${shorten(firstSqlLine(step.sql), 100)}`,
          );
        }
      } else if (step.kind === "record") {
        await tx`insert into "drizzle"."__drizzle_migrations" ("hash", "created_at") values (${step.hash}, ${step.createdAt})`;
      } else {
        await tx`update "drizzle"."__drizzle_migrations" set "created_at" = ${step.to} where "id" = ${step.rowId}`;
      }
    }
  });
  return affected;
}

// ---------------------------------------------------------------------------
// Command line.

const STATE_LABEL = {
  fresh: "empty database",
  push: "schema from bun run db:push, no migration history",
  legacy: "database with migration history",
  unknown: "unrecognised database",
};

/** `host:port/database` of a connection string, never the credentials. */
export function describeTarget(url: string): string {
  const parsed = new URL(url);
  return `${parsed.hostname}:${parsed.port || "5432"}${parsed.pathname}`;
}

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Groups migration indexes into `first .. last (n)` lines. */
function summarize(tags: string[]): string {
  return tags.length === 1
    ? tags[0]
    : `${tags[0]} .. ${tags.at(-1)} (${tags.length})`;
}

export function formatRepairPlan(
  plan: RepairPlan,
  context: { target: string; apply: boolean },
): string {
  const verb = context.apply ? "Running" : "Would run";
  const lines = [`Database: ${context.target} (${STATE_LABEL[plan.state]})`];
  for (const note of plan.notes) lines.push(`Note: ${note}`);

  if (plan.blockers.length > 0) {
    lines.push("Refusing to change anything:");
    for (const blocker of plan.blockers) lines.push(`  - ${blocker}`);
    return lines.join("\n");
  }

  const sql = plan.steps.filter(
    (step): step is Extract<RepairStep, { kind: "sql" }> => step.kind === "sql",
  );
  const records = plan.steps.filter(
    (step): step is Extract<RepairStep, { kind: "record" }> =>
      step.kind === "record",
  );
  const retimes = plan.steps.filter(
    (step): step is Extract<RepairStep, { kind: "retime" }> =>
      step.kind === "retime",
  );
  if (plan.steps.length === 0) {
    lines.push("Nothing to repair.");
  }
  if (sql.length > 0) {
    lines.push(`${verb} ${sql.length} statement(s):`);
    for (const step of sql) {
      const data = step.data ? " [changes rows]" : "";
      lines.push(
        `  ${step.tag} #${step.statement + 1}${data}: ${shorten(firstSqlLine(step.sql), 100)}`,
      );
    }
  }
  if (records.length > 0) {
    lines.push(
      `${context.apply ? "Recording" : "Would record"} ${records.length} migration(s) in drizzle.__drizzle_migrations: ${summarize(records.map((step) => step.tag))}`,
    );
  }
  if (retimes.length > 0) {
    lines.push(
      `${context.apply ? "Moving" : "Would move"} ${retimes.length} history row(s) to the repaired when:`,
    );
    for (const step of retimes) {
      lines.push(`  ${step.tag}: ${step.from} -> ${step.to}`);
    }
  }
  lines.push(
    plan.pending.length > 0
      ? `Left for bun run db:migrate: ${summarize(plan.pending)}`
      : "bun run db:migrate has nothing left to apply.",
  );
  if (!context.apply && plan.steps.length > 0) {
    lines.push(
      "Dry run: nothing was changed. Apply with: bun run db:migrate:repair -- --apply",
    );
  }
  return lines.join("\n");
}

/** `--apply` applies, `--dry-run` (the default) only prints. */
export function parseFlags(args: string[]): "dry-run" | "apply" {
  const { values } = parseArgs({
    args,
    options: {
      "dry-run": { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
    },
  });
  if (values["dry-run"] && values.apply) {
    throw new Error("Pass either --dry-run or --apply, not both");
  }
  return values.apply ? "apply" : "dry-run";
}

/**
 * Same rule as src/db/index.ts: a remote host is encrypted unless the
 * connection string names sslmode itself.
 */
function tlsOptions(url: string): { ssl?: "require" } {
  const local = ["localhost", "127.0.0.1", "::1"];
  try {
    return !/[?&]sslmode=/.test(url) && !local.includes(new URL(url).hostname)
      ? { ssl: "require" }
      : {};
  } catch {
    return {};
  }
}

async function main(args: string[]): Promise<number> {
  const apply = parseFlags(args) === "apply";
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const migrations = loadMigrations();
  const target = describeTarget(url);
  // "schema drizzle already exists" notices are noise here.
  const sql = postgres(url, { max: 1, onnotice: () => {}, ...tlsOptions(url) });
  const read = async () =>
    buildRepairPlan({
      migrations,
      rows: await loadMigrationRows(sql),
      catalog: await loadCatalog(sql),
    });

  try {
    const plan = await read();
    console.log(formatRepairPlan(plan, { target, apply }));
    if (plan.blockers.length > 0) return 1;
    if (!apply || plan.steps.length === 0) return 0;

    const affected = await applyRepairPlan(sql, plan);
    plan.steps
      .filter(
        (step): step is Extract<RepairStep, { kind: "sql" }> =>
          step.kind === "sql",
      )
      .forEach((step, at) => {
        if (step.data) {
          console.log(
            `  ${step.tag} #${step.statement + 1}: ${affected[at]} row(s)`,
          );
        }
      });
    // Prove the result: a plan over the committed database must be empty.
    const after = await read();
    if (after.steps.length > 0 || after.blockers.length > 0) {
      console.log(formatRepairPlan(after, { target, apply: true }));
      console.log("Applied, but the database is still not consistent.");
      return 1;
    }
    console.log(
      `Applied. Left for bun run db:migrate: ${after.pending.length > 0 ? summarize(after.pending) : "nothing"}`,
    );
    return 0;
  } finally {
    await sql.end();
  }
}

// Only auto-run when invoked directly (`bun scripts/db-migrate-repair.ts`);
// importing this module (unit tests) must not connect to anything.
const invokedDirectly =
  typeof process.argv[1] === "string" &&
  /(^|[\\/])db-migrate-repair\.(ts|js|cjs|mjs)$/.test(process.argv[1]);
if (invokedDirectly) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`db-migrate-repair failed, nothing was changed: ${reason}`);
      process.exit(1);
    });
}
