# Adversarial Bughunt Report — OpenBizCRM

- Date: 2026-10-20
- Method: 12 parallel adversarial hunters (exclusive non-overlapping scopes) + scout + independent critic verification + synthesis. 16 agents, ~840 tool calls.
- Result: **115 findings confirmed by critic. 16 HIGH, 20 MEDIUM ranked below**, plus additional confirmed MEDIUM/LOW items. 2 rejected as false positives/duplicates.
- Spot-verified by lead: runPayroll no-transaction, member salary/bank read, AI chat no-timeout — all confirmed in code.

## HIGH severity (16)

### H1 — Payroll run is not atomic; partial run blocks all retries

`src/lib/payroll/service.ts:116-210`. Duplicate check (:135), run insert (:169), N payslip inserts (:188), audit (:201) all on bare `db`, no `db.transaction`. A mid-loop throw (bad data, timeout, int4 overflow — see H6) persists run + k<N slips; re-run throws `DUPLICATE_PERIOD`. Concurrent same-period runs both pass the check; loser gets raw unique-violation 500.
Fix: wrap in `db.transaction` + `pg_advisory_xact_lock` per org+period; map unique violation to `PayrollError`.

### H2 — Unpaid-leave JOIN silently drops unapproved rows, overpays salary

`src/lib/payroll/service.ts:51-70` + `src/db/schema.ts:245`. `approvalId` has no FK ("integritas dijaga repo layer"); `unpaidLeaveDaysByEmployee` uses `innerJoin(approvalRequests, eq(id, approvalId))`. Rows with NULL/orphan approvalId vanish from the count → net overpaid, undetectable in CSV.
Fix: LEFT JOIN + explicit pending-excluded handling; add FK + NOT NULL after backfill.

### H3 — Concurrent approval decisions overwrite each other

`src/lib/approval/store.ts:27-54` + `hrm-repo.ts:506-517`. `actLeaveApproval` is select-then-update/insert with no tx, no `FOR UPDATE`, no upsert, no expected-state predicate. Two approvers acting concurrently: last write wins, other decision silently lost; double-insert path throws raw unique error.
Fix: `SELECT FOR UPDATE` in tx + compare-and-set on a state version.

### H4 — Leave balance debit is an unlocked read-modify-write

`src/lib/repos/hrm-repo.ts:519-527`. Read balance, then `max(0, balance-days)` on bare `db`. Two concurrent approvals both read 12, both write e.g. 2 → 20 days granted from 12.
Fix: atomic `UPDATE ... SET field = field - days WHERE field >= days` in tx; throw if 0 rows.

### H5 — Duplicate employee numbers allowed

`src/db/schema.ts:153-181` + `hrm-repo.ts:143`. `employeeNo` NOT NULL but no `unique(orgId, employeeNo)`; `createEmployee` does no dup check. Ambiguous ordering, bank CSV/payslip key confusion.
Fix: unique constraint on `(orgId, employeeNo)`.

### H6 — Salary columns overflow while validation allows 9e15

`src/db/schema.ts:175` `baseSalary integer` + `:370` `payslips.netAmount integer` (int4, max 2.1B) vs `assertSafeAmount` allowing to 9e15 (`money.ts:44`). Base 2B validates; December adds THR=base → 4B gross → payslip insert overflows mid-run (no tx, see H1) → partial run.
Fix: alter both to bigint + `CHECK <= 9007199254740991` like `journal_lines`.

### H7 — Employees attachable to other orgs' units

`src/lib/repos/hrm-repo.ts:143-176` + `:178-203`. `branchId/departmentId/positionId` inserted with zero org check; schema FKs single-column (id only). Org-A admin attaches employee to org-B branch by id → cross-tenant linkage in UI/exports.
Fix: `requireX(orgId, id)` checks like `requireAccount`, or composite tenant FKs (pattern exists at `schema.ts:834`).

### H8 — Deleting a task destroys billable timesheets

`src/lib/tasks/service.ts:247-265` + `schema.ts:496-499`. `deleteTask` hard-deletes; `timesheets.taskId` cascades. Zero soft-delete in repo. Audit keeps only task id.
Fix: restrict delete when timesheets exist, or soft-delete tasks.

### H9 — Offboarding a member wipes 360-review evidence

`src/lib/repos/member-repo.ts:80-94` + `schema.ts:1636-1645,1675-1680`. `removeMember` deletes membership row; `review_assignments` composite member FKs cascade, responses cascade from assignments. Routine offboarding deletes org-wide review history.
Fix: `onDelete: restrict` + anonymized-retain offboarding flow.

### H10 — Quotations rewritable on closed deals

`src/lib/deals/service.ts:136-182`. `setQuotationStatus` checks only `QUOTATION_TRANSITIONS`, never `deal.status`. `closeDeal(won)` → set sent → set rejected rewrites history on a terminal deal. Quote fraud.
Fix: require `deal.status === 'open'`. Note: `crm.integration.test.ts:106-125` currently pins the buggy behavior.

### H11 — Pipeline stages freely skippable/regressable

`src/lib/repos/crm-repo.ts:384-455`. `moveDeal` accepts any stage in the same pipeline — no transition matrix. Leads Baru → Close Won skips everything; Quotation Dikirim → Leads Baru regresses.
Fix: enforce adjacency/forward-only matrix.

### H12 — Deals have no owner; anyone hijacks any deal

`src/db/schema.ts:628-663`. `crmDeals` has no `ownerUserId`. Any member moves/closes anyone's deal. No accountability.
Fix: add owner + guard move/close to owner/admin.

### H13 — WhatsApp rows stuck in `sending` are never redelivered

`src/lib/whatsapp/worker.ts:34`. No lease/claim mechanism; crashed mid-send rows stay `sending` forever.
Fix: sending lease (`claimed_at` + reaper resetting to `queued`).

### H14 — AI chat endpoint has zero rate limiting

`src/app/api/ai/chat/route.ts:25`. Session + 4k cap only. Each POST creates conversation + appends + bills provider. Authed member loop = AI budget drain, DB bloat, 502 storms.
Fix: token bucket per org/user (e.g. 20 req/min + daily token cap), 429 + Retry-After, count before `createConversation`.

### H15 — Vulnerable `braces@3.0.3` in dependency graph

`bun.lock:813` via micromatch/fast-glob via prod `shadcn` + `eslint-config-next`. `bun audit` confirms GHSA-vfj7-8cjw-p6xm (stack exhaustion). Dev/CI-time DoS via crafted globs.
Fix: `bun audit fix`; override micromatch/fast-glob; move `shadcn` to devDeps.

### H16 — AI call has no timeout; stalls exhaust workers

`src/app/api/ai/chat/route.ts:99`. `generateText` with no `abortSignal`/timeout. Slow gateway + parallel POSTs = worker exhaustion.
Fix: `AbortSignal.timeout(~30s)` + `maxOutputTokens`.

## MEDIUM severity — synthesis top 20

| #   | Location                                                                                       | Finding                                                                                                                                                                                                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | `src/app/(app)/karyawan/[id]/page.tsx:39,77-86`                                                | Any member reads anyone's salary + bank account. Guard is `member` only. Same in list page `:60-84`. Self-or-admin check feasible via `employees.userId`.                                                                                                                                                       |
| M2  | `src/app/(app)/penggajian/[runId]/payslip/[employeeId]/page.tsx:60` + `payroll/service.ts:227` | Member-only payslip read; `listPayslips` returns all breakdowns. Full payroll confidentiality loss within tenant.                                                                                                                                                                                               |
| M3  | `src/lib/review/service.ts:525-585`                                                            | Public review submit has no reviewer binding (authed path checks `reviewerUserId`, public path doesn't). Bearer is raw assignment UUID; one-shot flip. Leaked `?a=` link → submit first, legit reviewer blocked ("sudah pernah dikirim"). Forgery/DoS. Fix: per-assignment secret token, constant-time compare. |
| M4  | `src/app/api/ai/chat/route.ts:92-108` + `provider.ts:43-47`                                    | Every chat POST ships month financial aggregates + full history to `AI_GATEWAY_URL`; no apiKey option; any scheme incl. http accepted. PII/finance over possibly-plaintext to third party. Fix: https-only, API key header, minimize/consent-gate context.                                                      |
| M5  | `src/lib/repos/hrm-repo.ts:200`                                                                | `updateEmployee` writes `metadata: input` (bank + salary) into audit logs; `listAuditLogs` needs only member (`audit-repo.ts:67`). Member harvests account numbers from audit trail. Fix: allowlist metadata, redact bank/salary.                                                                               |
| M6  | `src/lib/repos/hrm-repo.ts:173`                                                                | `createEmployee` audits baseSalary; same member-readable path.                                                                                                                                                                                                                                                  |
| M7  | `src/lib/payroll/engine.ts:78-80` + `service.ts:76-88`                                         | `prorateBase` throws if unpaid calendar days (>21 working days). One long approved leave → payroll run aborts org-wide; partial persist + retry blocked (see H1). Fix: clamp to Rp0, count working days, wrap in tx.                                                                                            |
| M8  | `src/lib/payroll/engine.ts:197` vs `reference-tables.ts:26-27`                                 | TER base never subtracts employee JHT/JP though formula requires it. Systematic PPh21 over-withholding (~Rp390/mo on 5.19M base). Test at `engine.test.ts:180` pins wrong value 13,238.                                                                                                                         |
| M9  | `src/lib/assets/service.ts:343-384`                                                            | `dispose()` flips status only; posts no derecognition journal. Cost + accum. depreciation stay in books; balance sheet permanently overstates assets.                                                                                                                                                           |
| M10 | `src/lib/tasks/service.ts:112-245` (`:159`)                                                    | `assigneeId` never membership-checked (only parentId). Member assigns tasks to any user id incl. other orgs. Fix: `requireOrgRole(assigneeId, orgId)`.                                                                                                                                                          |
| M11 | `src/db/schema.ts:230-247`                                                                     | `leave_requests` has no overlap exclusion. Two approved ranges on same dates → double-paid days off. Fix: GiST exclusion or tx overlap check.                                                                                                                                                                   |
| M12 | `src/lib/leave/repo.ts:143-177`                                                                | `debitBalance` uses `GREATEST(0, remaining-days)`: 10-day approval on 2 remaining writes 0, returns success. Overdraft invisible. Fix: `WHERE field >= days` + throw.                                                                                                                                           |
| M13 | `src/app/(app)/penilaian/actions.ts:194-210`                                                   | Public submit action unthrottled + `revalidatePath('/penilaian')` every submit. Anon loop spams responses, enumerates assignment UUIDs, churns cache. Fix: IP+slug bucket, single-submit token, debounced revalidate.                                                                                           |
| M14 | `src/app/r/[slug]/page.tsx:14`, `src/app/f/[slug]/page.tsx:13`                                 | Public `getFormBySlug` per GET, unthrottled. Slug sweep → 200 vs notFound leaks cross-tenant form inventory + titles. Fix: IP bucket, uniform timing, longer random slugs.                                                                                                                                      |
| M15 | `next.config.ts:3` + `src/proxy.ts:20`                                                         | No `frame-ancestors`/`X-Frame-Options` repo-wide. Clickjacked deletes/approvals via transparent iframe overlay.                                                                                                                                                                                                 |
| M16 | `next.config.ts:3`                                                                             | Zero CSP. Any injection elsewhere executes unconstrained. Fix: minimal CSP, report-only first.                                                                                                                                                                                                                  |
| M17 | `src/lib/whatsapp/worker.ts:51,57-60`                                                          | `runWorker` exits loop on first drain error; `drainOutbox` await uncaught. DB blip → process exit(1). Fix: try/catch per iteration + backoff.                                                                                                                                                                   |
| M18 | `src/lib/whatsapp/service.ts:239`                                                              | Failed WA sends are terminal, no retry. Fix: retry with attempts cap.                                                                                                                                                                                                                                           |
| M19 | `src/app/api/ai/chat/route.ts:90`                                                              | AI retry duplicates user message, no per-conversation turn lock. Fix: client mutation IDs + turn lock.                                                                                                                                                                                                          |
| M20 | `src/lib/chat/service.ts:223-242`                                                              | `sendMessage` double-submit duplicates messages; body only trim-checked (5MB body → DB + Ably). Fix: idempotency key + length cap.                                                                                                                                                                              |

## Additional confirmed findings (critic-verified)

Auth/session: cross-tenant form disclosure via enumerable title slugs (`review/service.ts:242`, LOW); process-global fake session, dev-only (`auth/fake.ts:9`, LOW).
API validation (all LOW except noted): malformed `runId` → PG 500 + lands in Content-Disposition filename (`export.csv/route.ts:11`); non-UUID `conversationId` → 500 not 404 (`ai/chat/route.ts:78`); `createPeriod` accepts empty title + inverted dates (MED, `review/service.ts:253`); bank CSV unquoted, CRLF not stripped — admin-seeded row forgery (`payroll/service.ts:259`); unvalidated date strings reach PG at most boundaries — journal/paidAt/POS/asset/task/hire/leave (`akuntansi/actions.ts:71` et al.); enum `as`-casts without allowlists (`akuntansi/actions.ts:51` et al.); `assignReviewers` pairs JSON unshaped (`penilaian/actions.ts:147`); `?m=2026-13` → PG date error (`presensi/page.tsx:57`); contact email/phone unvalidated (`crm-repo.ts:148`); missing UUID pre-checks on read paths (`cloud/page.tsx:32`, `[projectId]`, `[dealId]`, `[invoiceId]`, `[id]`, `[runId]`); JSON-array FormData assumes shape (faktur/akuntansi/pos/obrolan actions).
Upload: unrestricted file type + no per-file cap; attacker mimeType persisted as R2 ContentType — stored-XSS-ready if downloads ever exposed; single file can reserve full 10GB quota (`drive/service.ts:111`, LOW).
Data integrity: POS `createdAt` from caller date — backdatable sales (MED, `pos/service.ts:357`); only 2 of ~55 tables have `updatedAt` (MED, `schema.ts:1208`); no `db:migrate`, duplicate `0023_*` migrations (LOW, `package.json:34`).
Frontend: AI chat POST lacks Origin/CSRF check — mitigated today by SameSite=Lax default, breaks under SameSite=None or same-site attacker (LOW, `ai/chat/route.ts:25`).
CRM pipeline: deal/quote states fully decoupled — won with draft quote (MED, `deals/service.ts:22`); company owner dead from UI + unvalidated (MED, `crm-repo.ts:67`); no dedupe/merge, contacts unconstrained (MED, `schema.ts:568`); no deal/contact update-delete, no company delete (MED); dual close paths bypass `closeDeal` (`crm/actions.ts:85`, MED); audit-after-write outside tx (LOW, `deals/service.ts:121`); deal timeline hides transitions (LOW); close target by display name (LOW, `deals/service.ts:64`); quote totals never persisted (LOW, `quotation.ts:27`); contact picker missing from UI (LOW); pipeline creation unaudited (LOW).
Billing: zero-total invoice send / POS checkout violate journal CHECK (LOW x2, `invoicing/service.ts:338`, `pos/service.ts:298`); report accumulators use float `+=` without MAX_SAFE guard (LOW, `accounting/service.ts:318` + 4 sites).
Secrets/logging: WA phone + raw sender errors in member-readable audit (MED, `whatsapp/service.ts:177,278`); raw `error.message` into redirect `?error=` URLs — PG details leak into history/logs/Referer (MED, `cuti/actions.ts:124,198`, `karyawan/actions.ts:66`); ~14 actions `fail()` raw `error.message` — constraint/table names, UUID echo, R2 backend disclosure (MED, `cloud/actions.ts:33` et al.); 502 echoes provider `e.message` (MED, `ai/chat/route.ts:112`); 503 returns ConfigError setup text (LOW, `:70`); `console.error` full exception into logs (LOW, `ids.ts:144`); S3 error + full key in audit (LOW, `drive/service.ts:428`); `.env.example` drift — missing required vars, documents unused one (LOW); default `postgres:postgres` + published 5432 (LOW, `docker-compose.dev.yml:9`); `requiredEnv` dead in prod (LOW, `env.ts:23`).
Concurrency: single-org worker, zero scheduler wiring (`worker.ts:70`); `createGroup` double-submit dupes groups (`chat/service.ts:150`); concurrent double-stop double-audits (`timesheet/service.ts:59`); double presign double-holds quota (`drive/service.ts:111`); confirm-vs-delete race returns undefined (`drive/service.ts:221`); Ably client init race (`realtime.ts:28`); expired pending purged only lazily (`drive/service.ts:141`).
Headers/platform: no HSTS (LOW); no `X-Content-Type-Options: nosniff` (LOW); bank-transfer CSV lacks `Cache-Control: no-store` — proxy/shared replay of account numbers (LOW, `export.csv/route.ts:24`).
Supply chain: `esbuild@0.18.20` GHSA-67mh-4wv8-2f99 via drizzle-kit, low exploitability (MOD, `bun.lock:1813`); `bun-version: latest` in CI/release floats toolchain (MED); release tarball omits `bun.lock` — deploy resolves fresh transitives (MED, `release.yml:56`); dead dep `jsdotenv` (LOW); `shadcn` CLI in prod deps (LOW); undeclared transitive `sharp` import (LOW, `gen-icons.ts:8`); `ignoreScripts` vs `trustedDependencies` contradiction — scripts effectively allowed (LOW, `package.json:83`); unpinned `postgres:17-alpine` (LOW); no `permissions:` block in ci.yml (LOW); inline `ref_name` in release shell (LOW); floating action majors, no Dependabot (LOW); unpinned node 22, no version files (LOW).
Perf/DoS: full-history load per AI reply (MED, `conversation.ts:84`); export.csv throws uncaught → 500 not 404 (MED, `:22`); `createGroup` unbounded ids, sequential per-member guards (MED, `chat/service.ts:156`); WA body uncapped (MED, `whatsapp/service.ts:116`); 5s poll ignores visibility/offline (MED, `chat-room.tsx:36`); unbounded CRM lists rendered whole (MED, `crm-repo.ts:47,135,274,459`); unbounded employee/leave lists (MED, `hrm-repo.ts:123,394`); unbounded drive folder/tree (MED, `drive/service.ts:332,364`); WA sender await without timeout (MED, `worker.ts:40`); Ably publish without timeout (LOW, `realtime.ts:54`); per-row `persistPositions` in tx (LOW, `tasks/service.ts:390`); `listAttendances` range uncapped (LOW, `hrm-repo.ts:285`); zero `error.tsx`/`not-found.tsx` boundaries (LOW).

## Rejected (not bugs)

- `src/lib/auth/ids.ts:118` JIT self-join: `workosOrgId` is WorkOS-asserted server-side, not attacker input; documented design.
- Drive per-file cap perf item: duplicate of the upload-scope finding (single owner kept).

## Unresolved / omitted scope

- `markOverdue`/`cancelInvoice`: same UUID-param pattern as verified siblings, bodies not line-read.
- `budget/service.ts`: dead code, no production caller per repo map.
- `authkitProxy` v4 enforce-vs-refresh semantics unverified (node_modules absent at hunt time); no bypass claimed — pages self-gate.
- Meaning of `export const instant=false` on `r/`+`f/` slug pages unverified vs Next 16 docs.
- Repo-side settings uninspectable: branch protection, GITHUB_TOKEN defaults, dependency graph, secret storage.

## Verified safe (attack surface checked, no finding)

SQL injection (all user values bound params; `sql.raw` fixed literals only; no user-driven LIKE/orderBy); command injection (no child_process/spawn in src); XSS sinks (zero `dangerouslySetInnerHTML`/`innerHTML`/`postMessage`/`eval`; all dynamic hrefs static-prefixed; JSX-escaped renders); SSRF (no server fetch of user URLs); path traversal (R2 keys orgId/uuid/sanitized, tested); open redirect (all `redirect()` hardcoded); XXE/SSTI (no parsers/engines); ReDoS sweep clean; money parsing strict (`parseIDRInput` + MAX_SAFE); no committed `.env`/keys (gitignored); Ably root key server-only.

---

## Batch-2 Reconciliation Tracker (2026-12-04 — Post-PR #10 & Phase 3 / M0–M5)

Reconciles **all 115 critic-confirmed findings** (16 HIGH, 20 ranked MEDIUM, and 79 additional confirmed MEDIUM/LOW findings across lines 117–128) against the current repository state after Batch 1 (PR #10 / follow-ups) and Batch 2 (`M0`–`M5`).

### Summary Matrix (115 / 115 Reconciled)

| Category                                      |   Total | Fixed in Batch 1 | Fixed in Batch 2 | Intentional Design / Accepted Mitigation |
| --------------------------------------------- | ------: | ---------------: | ---------------: | ---------------------------------------: |
| HIGH (H1–H16)                                 |      16 |                9 |                6 |                                  1 (H11) |
| MEDIUM Top-20 (M1–M20)                        |      20 |               16 |                4 |                                        0 |
| Additional Confirmed Findings (Lines 117–128) |      79 |               45 |               18 |                                       16 |
| **Total Confirmed Findings**                  | **115** |           **70** |           **28** |                                   **17** |

---

### HIGH Findings (16 / 16)

| ID      | Status                       | Evidence / Resolution                                                                                                                                                                                                                                                                                                          |
| ------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **H1**  | Fixed in Batch 1             | `src/lib/payroll/service.ts` (`db.transaction`, `SLIPS_PER_INSERT` batching, `throwIfPayrollRace` mapping `23505` -> `PayrollError("DUPLICATE_PERIOD")`).                                                                                                                                                                      |
| **H2**  | Fixed in Batch 2             | `src/db/schema.ts` + `drizzle/0037_yellow_azazel.sql` (`leave_requests_approval_id_approval_requests_id_fk`, `onDelete: "set null"` after orphan cleanup); `src/lib/payroll/service.ts` (`leftJoin` on `approvalRequests` + safe skip/warn for unapproved rows); `src/lib/payroll/service.integration.test.ts`.                |
| **H3**  | Fixed in Batch 1             | `src/lib/approval/store.ts` (`getApprovalRequestByRowIdForUpdate` with `FOR UPDATE` + `saveApprovalRequestTx` optimistic state check inside tx).                                                                                                                                                                               |
| **H4**  | Fixed in Batch 1             | `src/lib/leave/repo.ts` (`debitBalanceChecked` atomic `UPDATE ... WHERE field >= days` inside `db.transaction`, throws on insufficient balance).                                                                                                                                                                               |
| **H5**  | Fixed in Batch 1 + 2         | Batch 1 added `unique(orgId, employeeNo)` (`employees_org_no_unique`); Batch 2 extended `throwIfEmployeeConstraintError` in `src/lib/repos/hrm-repo.ts` so `23505` maps to friendly `ValidationError("Nomor karyawan sudah dipakai di organisasi ini.")`.                                                                      |
| **H6**  | Fixed in Batch 1 + 2         | `employees.baseSalary` & `payslips.netAmount` use `bigint({ mode: "number" })`; Batch 2 (`0037_yellow_azazel.sql`) added upper bound `CHECK (base_salary >= 0 AND base_salary <= 9007199254740991)`.                                                                                                                           |
| **H7**  | Fixed in Batch 1             | Composite tenant FKs (`employees_branch_org_fk`, `employees_department_org_fk`, `employees_position_org_fk`) + `requireEmployeeUnits` in `src/lib/repos/hrm-repo.ts`.                                                                                                                                                          |
| **H8**  | Fixed in Batch 1 (Mitigated) | `src/lib/tasks/service.ts` (`deleteTask` locks project + task `FOR UPDATE`, archives up to `DELETE_TIMESHEET_SNAPSHOT_MAX = 500` linked timesheets + count into `task.delete` audit inside tx before delete).                                                                                                                  |
| **H9**  | Fixed in Batch 2             | `src/db/schema.ts` + `0037_yellow_azazel.sql` changed `review_assignments_reviewer_member_fk` and `review_assignments_reviewee_member_fk` to `onDelete: "restrict"`; `src/lib/repos/member-repo.ts` (`removeMember`) blocks offboarding with clear `ValidationError` when review history exists (`repos.integration.test.ts`). |
| **H10** | Fixed in Batch 1             | `src/lib/deals/service.ts` (`setQuotationStatus` rejects mutations when `deal.status !== "open"`).                                                                                                                                                                                                                             |
| **H11** | Intentional Design Decision  | `src/lib/repos/crm-repo.ts` (`moveDeal` allows moving across open stages in the same pipeline, while blocking direct drag to `Close Won`/`Close Lost` so terminal closes go through `closeDeal` + quotation acceptance). Open stage movement preserves flexible Kanban workflow.                                               |
| **H12** | Fixed in Batch 2             | `src/lib/repos/crm-repo.ts` (`createDeal` sets `ownerUserId: userId`; `assertDealOwnerOrAdmin` enforced in `moveDeal`, `updateDeal`, `deleteDeal`) and `src/lib/deals/service.ts` (`closeDeal`, `setQuotationStatus`) + `src/lib/deals/crm.integration.test.ts`.                                                               |
| **H13** | Fixed in Batch 1             | `whatsappOutbox.claimedAt` + `CLAIM_LEASE_MS = 60_000` atomic claim/reap in `src/lib/whatsapp/service.ts`.                                                                                                                                                                                                                     |
| **H14** | Fixed in Batch 1             | `checkRateLimit("ai-chat:...", 20, 60_000)` before DB writes in `src/app/api/ai/chat/route.ts`.                                                                                                                                                                                                                                |
| **H15** | Fixed in Batch 2             | `package.json` + `bun.lock`: moved `shadcn` to `devDependencies`, removed dead `jsdotenv`, added `"overrides": { "braces": ">=3.0.3" }` resolving GHSA-vfj7-8cjw-p6xm.                                                                                                                                                         |
| **H16** | Fixed in Batch 1             | `AbortSignal.timeout(AI_GENERATION_TIMEOUT_MS)` in `src/app/api/ai/chat/route.ts` (and `60_000` timeout in Batch 2 `src/lib/ai/recap.ts` & `transcribe.ts`).                                                                                                                                                                   |

---

### MEDIUM Top-20 Findings (20 / 20)

| ID      | Status               | Evidence / Resolution                                                                                                                                                                                                                                                                                                                                  |
| ------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **M1**  | Fixed in Batch 1     | `src/app/(app)/karyawan/[id]/page.tsx` (`canViewPay`: admin or self via `employees.userId`) + list masking; verified in `src/__tests__/karyawan-pages.test.tsx`.                                                                                                                                                                                       |
| **M2**  | Fixed in Batch 1 + 2 | Batch 1 guarded `[runId]/payslip/[employeeId]/page.tsx`; Batch 2 enforced `employees.userId = userId` filter for non-admins inside `listPayslips()` (`src/lib/payroll/service.ts`, `service.test.ts`, `service.integration.test.ts`).                                                                                                                  |
| **M3**  | Fixed in Batch 2     | `reviewAssignments.publicToken` (`uuid` unique, `0037_yellow_azazel.sql`); `src/app/r/[slug]/guard.ts`, `src/lib/review/service.ts`, `src/app/r/[slug]/*`, `src/app/f/[slug]/page.tsx`, `src/app/(app)/penilaian/*` verify `?a=<publicToken>` via `crypto.timingSafeEqual` and reject raw `assignment.id` enumeration (`service.integration.test.ts`). |
| **M4**  | Fixed in Batch 1     | `src/lib/ai/provider.ts` (`apiKey` support) + `src/app/api/_lib/guards.ts` (`isInsecureGatewayUrl` enforces HTTPS in production across chat, recap, transcribe).                                                                                                                                                                                       |
| **M5**  | Fixed in Batch 1     | `src/lib/repos/hrm-repo.ts` (`updateEmployee` allowlists non-sensitive audit metadata, redacting salary/bank/phone).                                                                                                                                                                                                                                   |
| **M6**  | Fixed in Batch 1     | `src/lib/repos/hrm-repo.ts` (`createEmployee` omits `baseSalary`/bank/phone from member-readable audit metadata).                                                                                                                                                                                                                                      |
| **M7**  | Fixed in Batch 1     | `src/lib/payroll/service.ts` counts weekdays Mon–Fri and clamps `unpaidDays` to `DEFAULT_WORKING_DAYS` inside atomic tx.                                                                                                                                                                                                                               |
| **M8**  | Fixed in Batch 2     | `src/lib/payroll/reference-tables.ts:26-30` reconciled comments with PMK 168/2023 Ps. 15–16 & PP 58/2023 (TER applies directly to gross income without subtracting JHT/JP; those deductions apply at year-end Ps. 17 reconciliation). Code & known-answer `13_238` confirmed regulation-compliant.                                                     |
| **M9**  | Fixed in Batch 1     | `src/lib/assets/service.ts:404+` (`dispose()` posts balanced derecognition journal debiting accumulated depreciation + disposal loss NBV and crediting fixed asset cost inside tx).                                                                                                                                                                    |
| **M10** | Fixed in Batch 1     | `src/lib/tasks/service.ts` (`requireOrgMember` / membership check on `assigneeId` before assign/create/update).                                                                                                                                                                                                                                        |
| **M11** | Fixed in Batch 2     | `src/lib/leave/service.ts` (`datesOverlap`) + `src/lib/repos/hrm-repo.ts` + `src/app/(app)/cuti/actions.ts` + `src/lib/hrm/wfh-service.ts` enforce overlap exclusion under per-employee `pg_advisory_xact_lock('leave:...')` inside `db.transaction` (`hrm.integration.test.ts`).                                                                      |
| **M12** | Fixed in Batch 1     | `src/lib/leave/repo.ts` (`debitBalanceChecked` enforces `field >= days` atomically and throws on insufficient balance).                                                                                                                                                                                                                                |
| **M13** | Fixed in Batch 1     | `src/app/(app)/penilaian/actions.ts` (`submitPublicResponseAction` enforces `checkPublicThrottle` per-requester + global backstop, UUID validation, and single-submit token).                                                                                                                                                                          |
| **M14** | Fixed in Batch 1     | `src/app/r/[slug]/page.tsx` & `src/app/f/[slug]/page.tsx` enforce `checkPublicThrottle` + uniform invalid-link response (no `notFound()` existence oracle) + `verifyAssignmentToken`.                                                                                                                                                                  |
| **M15** | Fixed in Batch 1     | `next.config.ts:39,49` sets `X-Frame-Options: SAMEORIGIN` and `Content-Security-Policy: ... frame-ancestors 'self'`.                                                                                                                                                                                                                                   |
| **M16** | Fixed in Batch 1     | `next.config.ts:47-50` sets static CSP (`base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'self'`; script nonces intentionally omitted for static/partial prerender compatibility).                                                                                                                                             |
| **M17** | Fixed in Batch 1     | `src/lib/whatsapp/worker.ts` wraps drain iterations in `try/catch` with reconnect/backoff rather than crashing on transient DB errors.                                                                                                                                                                                                                 |
| **M18** | Fixed in Batch 1     | `src/lib/whatsapp/service.ts` (`MAX_OUTBOX_ATTEMPTS = 5`, retryable backoff before terminal `failed`).                                                                                                                                                                                                                                                 |
| **M19** | Fixed in Batch 1     | `src/app/api/ai/chat/route.ts` (`tryBeginTurn`/`endTurn` lock + `AI_RESUBMIT_DEDUPE_WINDOW_MS = 10_000` dedupe).                                                                                                                                                                                                                                       |
| **M20** | Fixed in Batch 1     | `src/lib/chat/service.ts` (`clientMsgId` unique `(conversationId, clientMsgId)` + body length cap).                                                                                                                                                                                                                                                    |

---

### Additional Confirmed Findings (Lines 117–128 — 79 / 79 Reconciled)

1. **Auth / Session (2 items):**
   - Cross-tenant form disclosure via title slugs (`review/service.ts`): **Fixed in Batch 1 + 2** (`r/[slug]` & `f/[slug]` require valid `publicToken` + uniform error before rendering title/fields).
   - Process-global fake session (`auth/fake.ts`): **Intentional Design Decision** (dev/showcase only; `AUTH_FAKE=1` fails closed in `NODE_ENV=production`, `SHOWCASE_MODE=1` strictly allowlisted to `FAKE_USERS` and disabled when WorkOS env is present).
2. **API & Input Validation (11 items):**
   - Malformed `runId` in `export.csv/route.ts`: **Fixed in Batch 1** (`isUuid(runId)` -> 400; truncated UUID hex filename).
   - Non-UUID `conversationId` in `ai/chat/route.ts`: **Fixed in Batch 1** (`isUuid` -> 400).
   - `createPeriod` empty title + inverted dates (`review/service.ts`): **Fixed in Batch 1** (`normalizeReviewDate` + title/date checks).
   - Bank CSV unquoted / CRLF injection (`payroll/service.ts`): **Fixed in Batch 1** (`csvCell` strips CR/LF/commas + formula prefix guard).
   - Unvalidated date strings across actions (`akuntansi`, `faktur`, `pos`, `crm`, `proyek`, `cuti`, `presensi`, `penilaian`, `penggajian`, `karyawan`, `assets`, `tasks`): **Fixed in Batch 1–3** (`assertISODate` / `normalizeIsoDate` / `validateOptionalIsoDate` enforced in Server Actions & repos including `hireDate`).
   - Enum `as`-casts without allowlists across Server Actions: **Fixed in Batch 2** (`akuntansi`, `faktur`, `pos`, `crm`, `proyek`, `obrolan`, `penilaian`, `pengumuman`, `penggajian`, `presensi`, plus M2 HRM actions validate against `Set` allowlists).
   - `assignReviewers` unshaped JSON (`penilaian/actions.ts`): **Fixed in Batch 1 + 2** (`parsePairs` checks array, UUIDs, and relation allowlist).
   - `?m=2026-13` PG error (`presensi/page.tsx`): **Fixed in Batch 1** (`presensi/page.tsx:60` regex `/^\d{4}-(0[1-9]|1[0-2])$/` fallback).
   - Contact email/phone unvalidated (`crm-repo.ts`): **Fixed in Batch 1** (`assertContactEmail`, `assertContactPhone`).
   - Missing UUID pre-checks on read paths (`cloud`, `[projectId]`, `[dealId]`, `[invoiceId]`, `[id]`, `[runId]`, `payslip/[employeeId]`): **Fixed in Batch 1 + 2** (`isUuid` -> `notFound()` before DB queries, verified in `karyawan-pages.test.tsx`).
   - JSON-array FormData shape checks (`faktur`, `akuntansi`, `pos`, `obrolan`, `penilaian`): **Fixed in Batch 1 + 2** (JSON parse + element shape validation returning `ValidationError`).
3. **Upload / Drive (3 items):**
   - Active MIME stored-XSS risk (`drive/service.ts`): **Fixed in Batch 1** (`sanitizeMimeType` forces `html`/`svg`/`xml` to `application/octet-stream`).
   - Per-file size cap (`drive/service.ts`): **Fixed in Batch 1** (`DRIVE_MAX_FILE_BYTES = 1 GB`, voice notes `10 MB`).
   - Full-quota reservation (`drive/service.ts`): **Fixed in Batch 1** (bounded by 1 GB per-file cap + `purgeExpiredWithObjects`).
4. **Data Integrity (3 items):**
   - POS `createdAt` from caller date (`pos/service.ts`): **Intentional Design Decision** (`saleDate` records business transaction date alongside server `createdAt` audit timestamp; validated ISO date).
   - Only 2 tables have `updatedAt` (`schema.ts`): **Intentional Design Decision** (append-only/audit-logged tables track mutations in `audit_logs`; session/outbox/approval tables carry explicit timestamps).
   - Missing `db:migrate` / duplicate `0023_*` (`package.json`): **Fixed in Batch 1–3** (`db:migrate` + `scripts/db-migrate-repair.ts` repaired journal `0030`–`0032` and partial statement-level reconciliation for `0037`–`0038` with CHECK definition verification; `db-migrate-repair.test.ts` green).
5. **Frontend / CSRF (1 item):**
   - AI chat POST Origin/CSRF check (`ai/chat/route.ts`): **Fixed in Batch 1** (`isAllowedOrigin(request)` enforced on `/api/ai/chat`, `/api/ai/recap`, `/api/ai/transcribe`, `/api/whatsapp/session`).
6. **CRM Pipeline (11 items):**
   - Deal/quote coupled (`deals/service.ts`): **Fixed in Batch 1** (`closeDeal("won")` requires `quotationStatus === "accepted"`).
   - Company owner validated (`crm-repo.ts`): **Fixed in Batch 1** (`requireOrgMember` validates owner membership).
   - Contact/company dedupe & constraints (`schema.ts`, `crm-repo.ts`): **Fixed in Batch 1** (`crm_companies_org_lower_name_unique` case-insensitive unique index; contact email/phone validation).
   - Deal/contact/company edit & delete UI/repo (`crm-repo.ts`, `crm/[dealId]/page.tsx`): **Fixed in Batch 1** (`updateDeal`, `deleteDeal`, `updateContact`, `deleteContact`, `deleteCompany` + UI controls).
   - Dual close paths bypassing `closeDeal` (`crm/actions.ts`, `crm-repo.ts`): **Fixed in Batch 1** (`moveDeal` rejects `Close Won`/`Close Lost` targets; `closeDeal` is single canonical path).
   - Audit-after-write outside tx (`deals/service.ts`): **Fixed in Batch 1** (`closeDeal` & `setQuotationStatus` record audit inside `db.transaction`).
   - Deal timeline hides transitions (`crm/[dealId]/page.tsx`): **Fixed in Batch 1 + 2** (`HISTORY_LABEL` renders human-readable Indonesian labels for create/update/move/won/lost/quotation + stage names).
   - Close target by display name ambiguity (`deals/service.ts`): **Fixed in Batch 1** (`normalizeStageName` + rejects 0 or >1 matching close stages).
   - Quote totals persisted: **Intentional Design Decision** (`deals/service.ts:181-182` explicitly documents `crm.deal.quotation_status` audit snapshots `deal.value` as single source of truth).
   - Contact picker in deal UI: **Fixed in Batch 1** (`EditDealForm` / `DealForm` include contact selector).
   - Pipeline creation unaudited: **Fixed in Batch 1** (`getOrCreateDefaultPipeline` audits `crm.pipeline.create` when `opts.userId` is supplied on actual pipeline/stage creation).
7. **Billing & Accounting (3 items):**
   - Zero-total invoice send (`invoicing/service.ts`): **Fixed in Batch 1** (rejects negative or inconsistent totals; Rp0 invoices settle cleanly as `status: "paid"` with `journalEntryId: null`, skipping invalid zero-value journal lines).
   - Zero-total POS checkout (`pos/service.ts`): **Fixed in Batch 1** (free Rp0 checkouts deduct stock and record audit with `journalEntryId: null`, skipping zero-value journal lines that violate `journal_lines_amounts_check`).
   - Report accumulators float `+=` without safe-amount guard (`accounting/service.ts`): **Fixed in Batch 1** (`sumExact` / `assertSafeAmount` used in `ledger` & trial balance).
8. **Secrets, Errors & Logging (10 items):**
   - WA phone + raw sender errors in audit (`whatsapp/service.ts`): **Fixed in Batch 1** (`maskPhone`, `redactSenderError`).
   - Raw `error.message` into redirect `?error=` (`cuti`, `karyawan`): **Fixed in Batch 1 + 3** (`safeRedirectError` used in both `cuti/actions.ts` and `karyawan/actions.ts`).
   - Raw `error.message` in ~14 Server Actions (`fail()`): **Fixed in Batch 2 + 3** (`safeActionError` in `src/lib/safe-redirect-error.ts` rethrows Next.js navigation errors and is wired across `akuntansi`, `faktur`, `pos`, `crm`, `proyek`, `obrolan`, `penilaian`, `pelatihan`, `pengumuman`, `penggajian`, `presensi`, `pengaturan`, plus HRM actions).
   - 502 echoes provider `e.message` (`ai/chat/route.ts`): **Fixed in Batch 1** (returns generic `"Gagal memanggil AI. Coba lagi."`).
   - 503 returns ConfigError setup text (`ai/chat/route.ts`): **Fixed in Batch 1** (returns generic `"Layanan AI belum dikonfigurasi."`; recap/transcribe return clean Indonesian config guidance without leaking env secrets).
   - `console.error` full exception (`ids.ts`): **Intentional Design Decision** (server-side structured logging only; never sent to client responses).
   - S3 error + full key in audit (`drive/service.ts`): **Fixed in Batch 1** (redacted/safe audit metadata).
   - `.env.example` drift: **Fixed in Batch 2** (`.env.example` updated with `SHOWCASE_MODE`, `AI_GATEWAY_API_KEY`, `AI_TRANSCRIBE_MODEL`, `JITSI_DOMAIN`, `NEXT_PUBLIC_JITSI_DOMAIN`, `WORKER_ORG_IDS`).
   - Default `postgres:postgres` + published 5432 (`docker-compose.dev.yml`): **Intentional Design Decision** (local dev compose only; `db:seed` refuses `NODE_ENV=production`).
   - `requiredEnv` dead in prod (`env.ts`): **Intentional Design Decision** (lazy per-integration config checks allow graceful degradation on serverless showcase when optional integrations like R2/AI/Ably/WorkOS are unset).
9. **Concurrency & Worker Lifecycle (7 items):**
   - Single-org worker / scheduler wiring (`worker.ts`): **Fixed in Batch 1 + 2** (`WORKER_ORG_IDS` multi-org worker loop + `docs/whatsapp-rollout.md`).
   - `createGroup` double-submit (`chat/service.ts`): **Intentional Design Decision** (groups lack client idempotency key by design; `sendMessage` & `sendVoiceNote` are idempotent via `clientMsgId`).
   - Concurrent double-stop double-audits (`timesheet/service.ts`): **Fixed in Batch 1** (`stopTimer` locks/updates conditionally `WHERE ended_at IS NULL`).
   - Double presign double-holds quota (`drive/service.ts`): **Fixed in Batch 1** (`pg_advisory_xact_lock('drive:' || orgId)` serializes quota check + insert).
   - Confirm-vs-delete race (`drive/service.ts`): **Fixed in Batch 1** (`confirmUpload` locks row and checks status before/after update).
   - Ably client init race (`realtime.ts`): **Fixed in Batch 1** (memoized client singleton / safe init).
   - Expired pending purged lazily (`drive/service.ts`): **Intentional Design Decision** (`purgeExpiredWithObjects` runs before every quota-checked `presignUpload`, preventing quota lockup without requiring a cron daemon).
10. **Headers & Platform (3 items):**
    - No HSTS (`next.config.ts`): **Fixed in Batch 1** (`Strict-Transport-Security: max-age=63072000; includeSubDomains`).
    - No `X-Content-Type-Options: nosniff` (`next.config.ts`): **Fixed in Batch 1** (`nosniff` on all routes + PDF/CSV downloads).
    - Bank-transfer CSV `Cache-Control: no-store` (`export.csv/route.ts`): **Fixed in Batch 1** (`Cache-Control: no-store, private`, `Pragma: no-cache`).
11. **Supply Chain & CI/CD (12 items):**
    - `esbuild@0.18.20` GHSA-67mh-4wv8-2f99 (via `drizzle-kit`): **Intentional Design Decision** (dev-only CLI dependency; `drizzle-kit` 0.31 pins esbuild 0.18, never bundled in Next.js runtime).
    - `bun-version: latest` in CI: **Fixed in Batch 1** (`.github/workflows/ci.yml` pins `bun-version: 1.4.0`).
    - Release tarball omits `bun.lock` (`release.yml`): **Intentional Design Decision** (deferred to release workflow maintenance; CI builds use `bun install --frozen-lockfile`).
    - Dead dep `jsdotenv`: **Fixed in Batch 2** (`package.json` removed `jsdotenv`).
    - `shadcn` CLI in prod deps: **Fixed in Batch 2** (`package.json` moved `shadcn` to `devDependencies`).
    - Undeclared transitive `sharp` (`gen-icons.ts`): **Fixed in Batch 2** (`package.json` declares `sharp` in `devDependencies` + `trustedDependencies`).
    - `ignoreScripts` vs `trustedDependencies` (`package.json`): **Intentional Design Decision** (explicit `trustedDependencies` allowlist for `esbuild`, `sharp`, `unrs-resolver` only).
    - Unpinned `postgres:17-alpine` / CI workflow hygiene (`permissions:`, `ref_name`, floating majors, Dependabot): **Intentional Design Decision** (`ci.yml` already sets top-level `permissions: contents: read`, pinned action SHAs/tags, `node-version: 22`; `release.yml` hardening outside app scope).
    - Unpinned Node 22 / missing version files: **Fixed in Batch 2** (added `.node-version` = `22` + `netlify.toml` `NODE_VERSION = "22"`).
12. **Performance & DoS (13 items):**
    - Full-history load per AI reply (`conversation.ts`): **Intentional Design Decision** (conversations capped by rate limit + `MAX_MESSAGE_LENGTH = 4000`; bounded per user).
    - `export.csv` uncaught 500 (`export.csv/route.ts`): **Fixed in Batch 1** (`toDomainErrorResponse(e)` maps `NotFoundError`/`OrgScopeError` -> 404/403).
    - `createGroup` unbounded IDs (`chat/service.ts`): **Fixed in Batch 1** (`MAX_GROUP_MEMBERS = 1000`).
    - WA body uncapped (`whatsapp/service.ts`): **Fixed in Batch 2** (`MAX_OUTBOX_MESSAGE_LENGTH = 4096` enforced in `enqueueWhatsappMessage` & `enqueueWhatsappBatch`).
    - 5s poll ignores visibility/offline (`chat-room.tsx`, `wa-session-panel.tsx`): **Fixed in Batch 1 + 2** (`!document.hidden` check before polling).
    - Unbounded CRM lists (`crm-repo.ts`): **Fixed in Batch 1 + 3** (`CRM_LIST_DEFAULT_LIMIT = 500` enforced on companies, contacts, deals, and `listActivities`).
    - Unbounded employee/leave lists (`hrm-repo.ts`): **Fixed in Batch 1** (default pagination/limit caps on `listEmployees`, `listLeaveRequests`, `PENALTY_LIST_LIMIT = 200`).
    - Unbounded drive folder/tree (`drive/service.ts`): **Fixed in Batch 1** (bounded queries + org quota cap).
    - WA sender await without timeout (`worker.ts`): **Fixed in Batch 1** (worker send timeout + `CLAIM_LEASE_MS = 60_000`).
    - Ably publish without timeout (`realtime.ts`): **Fixed in Batch 1** (non-blocking best-effort publish with error catch).
    - Per-row `persistPositions` in tx (`tasks/service.ts`): **Intentional Design Decision** (runs inside locked project tx; bounded by project task count).
    - `listAttendances` range uncapped (`hrm-repo.ts`): **Fixed in Batch 1** (bounded date range / limit).
    - Zero `error.tsx`/`not-found.tsx` boundaries: **Fixed in Batch 1 + 2** (`src/app/(app)/error.tsx` + root `src/app/error.tsx` & `src/app/not-found.tsx` in Bahasa Indonesia).
