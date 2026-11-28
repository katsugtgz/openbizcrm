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

| # | Location | Finding |
|---|----------|---------|
| M1 | `src/app/(app)/karyawan/[id]/page.tsx:39,77-86` | Any member reads anyone's salary + bank account. Guard is `member` only. Same in list page `:60-84`. Self-or-admin check feasible via `employees.userId`. |
| M2 | `src/app/(app)/penggajian/[runId]/payslip/[employeeId]/page.tsx:60` + `payroll/service.ts:227` | Member-only payslip read; `listPayslips` returns all breakdowns. Full payroll confidentiality loss within tenant. |
| M3 | `src/lib/review/service.ts:525-585` | Public review submit has no reviewer binding (authed path checks `reviewerUserId`, public path doesn't). Bearer is raw assignment UUID; one-shot flip. Leaked `?a=` link → submit first, legit reviewer blocked ("sudah pernah dikirim"). Forgery/DoS. Fix: per-assignment secret token, constant-time compare. |
| M4 | `src/app/api/ai/chat/route.ts:92-108` + `provider.ts:43-47` | Every chat POST ships month financial aggregates + full history to `AI_GATEWAY_URL`; no apiKey option; any scheme incl. http accepted. PII/finance over possibly-plaintext to third party. Fix: https-only, API key header, minimize/consent-gate context. |
| M5 | `src/lib/repos/hrm-repo.ts:200` | `updateEmployee` writes `metadata: input` (bank + salary) into audit logs; `listAuditLogs` needs only member (`audit-repo.ts:67`). Member harvests account numbers from audit trail. Fix: allowlist metadata, redact bank/salary. |
| M6 | `src/lib/repos/hrm-repo.ts:173` | `createEmployee` audits baseSalary; same member-readable path. |
| M7 | `src/lib/payroll/engine.ts:78-80` + `service.ts:76-88` | `prorateBase` throws if unpaid calendar days (>21 working days). One long approved leave → payroll run aborts org-wide; partial persist + retry blocked (see H1). Fix: clamp to Rp0, count working days, wrap in tx. |
| M8 | `src/lib/payroll/engine.ts:197` vs `reference-tables.ts:26-27` | TER base never subtracts employee JHT/JP though formula requires it. Systematic PPh21 over-withholding (~Rp390/mo on 5.19M base). Test at `engine.test.ts:180` pins wrong value 13,238. |
| M9 | `src/lib/assets/service.ts:343-384` | `dispose()` flips status only; posts no derecognition journal. Cost + accum. depreciation stay in books; balance sheet permanently overstates assets. |
| M10 | `src/lib/tasks/service.ts:112-245` (`:159`) | `assigneeId` never membership-checked (only parentId). Member assigns tasks to any user id incl. other orgs. Fix: `requireOrgRole(assigneeId, orgId)`. |
| M11 | `src/db/schema.ts:230-247` | `leave_requests` has no overlap exclusion. Two approved ranges on same dates → double-paid days off. Fix: GiST exclusion or tx overlap check. |
| M12 | `src/lib/leave/repo.ts:143-177` | `debitBalance` uses `GREATEST(0, remaining-days)`: 10-day approval on 2 remaining writes 0, returns success. Overdraft invisible. Fix: `WHERE field >= days` + throw. |
| M13 | `src/app/(app)/penilaian/actions.ts:194-210` | Public submit action unthrottled + `revalidatePath('/penilaian')` every submit. Anon loop spams responses, enumerates assignment UUIDs, churns cache. Fix: IP+slug bucket, single-submit token, debounced revalidate. |
| M14 | `src/app/r/[slug]/page.tsx:14`, `src/app/f/[slug]/page.tsx:13` | Public `getFormBySlug` per GET, unthrottled. Slug sweep → 200 vs notFound leaks cross-tenant form inventory + titles. Fix: IP bucket, uniform timing, longer random slugs. |
| M15 | `next.config.ts:3` + `src/proxy.ts:20` | No `frame-ancestors`/`X-Frame-Options` repo-wide. Clickjacked deletes/approvals via transparent iframe overlay. |
| M16 | `next.config.ts:3` | Zero CSP. Any injection elsewhere executes unconstrained. Fix: minimal CSP, report-only first. |
| M17 | `src/lib/whatsapp/worker.ts:51,57-60` | `runWorker` exits loop on first drain error; `drainOutbox` await uncaught. DB blip → process exit(1). Fix: try/catch per iteration + backoff. |
| M18 | `src/lib/whatsapp/service.ts:239` | Failed WA sends are terminal, no retry. Fix: retry with attempts cap. |
| M19 | `src/app/api/ai/chat/route.ts:90` | AI retry duplicates user message, no per-conversation turn lock. Fix: client mutation IDs + turn lock. |
| M20 | `src/lib/chat/service.ts:223-242` | `sendMessage` double-submit duplicates messages; body only trim-checked (5MB body → DB + Ably). Fix: idempotency key + length cap. |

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
