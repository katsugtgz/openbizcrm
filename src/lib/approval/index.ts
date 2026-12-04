/**
 * Approval workflow engine + org-scoped persistence.
 * Pure state machine (createApproval, approve, reject, currentState, history)
 * paired with DbExecutor-aware Postgres storage (approval_requests).
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { approvalRequests } from "@/db/schema";
import type { DbExecutor } from "@/lib/org-scope";

export interface ApprovalStep {
  readonly approverId: string;
  readonly label?: string;
}

export type ApprovalChain = readonly ApprovalStep[];

export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface ApprovalEvent {
  readonly type: "requested" | "approved" | "rejected";
  readonly actorId: string;
  readonly level: number; // chain index the event applies to (0 for requested)
  readonly note?: string;
  readonly at: string; // ISO timestamp
}

export interface ApprovalRequest {
  readonly requestId: string;
  readonly requestedBy: string;
  readonly chain: ApprovalChain;
  readonly status: ApprovalStatus;
  readonly level: number; // current pending chain index
  readonly events: readonly ApprovalEvent[];
}

export interface ApprovalCurrentState {
  status: ApprovalStatus;
  level: number;
  currentApproverId: string | null; // null when terminal
}

export class ApprovalError extends Error {}

/** Not found, or found under a different organization (cross-org leak). */
export class ApprovalNotFoundError extends Error {
  constructor() {
    super("Approval request tidak ditemukan.");
    this.name = "ApprovalNotFoundError";
  }
}

function now(): string {
  return new Date().toISOString();
}

/** Runtime counterpart of the readonly types: freezes recursively. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

export function createApproval(input: {
  requestId: string;
  requestedBy: string;
  chain: ApprovalChain;
  at?: string;
}): ApprovalRequest {
  if (input.chain.length === 0) {
    throw new ApprovalError("Approval chain tidak boleh kosong.");
  }
  // Pemohon dalam rantai tidak pernah bisa approve (larangan self-approval),
  // jadi request akan terjebak pending selamanya — tolak sejak awal.
  if (input.chain.some((s) => s.approverId === input.requestedBy)) {
    throw new ApprovalError(
      "Pemohon tidak boleh menjadi bagian dari rantai persetujuan.",
    );
  }
  // Clone the caller's chain: later mutation of the caller's array must not
  // rewrite this request's immutable audit structure (deep freeze).
  return deepFreeze({
    requestId: input.requestId,
    requestedBy: input.requestedBy,
    chain: input.chain.map((step) => deepFreeze({ ...step })),
    status: "pending" as ApprovalStatus,
    level: 0,
    events: [
      deepFreeze({
        type: "requested" as const,
        actorId: input.requestedBy,
        level: 0,
        at: input.at ?? now(),
      }),
    ],
  });
}

export function currentState(req: ApprovalRequest): ApprovalCurrentState {
  const done = req.status !== "pending";
  return {
    status: req.status,
    level: req.level,
    currentApproverId: done ? null : req.chain[req.level].approverId,
  };
}

export function history(req: ApprovalRequest): readonly ApprovalEvent[] {
  return req.events;
}

function act(
  req: ApprovalRequest,
  type: "approved" | "rejected",
  actorId: string,
  note?: string,
): ApprovalRequest {
  if (req.status !== "pending") {
    throw new ApprovalError(
      `Request sudah terminal (status: ${req.status}); tidak bisa diact lagi.`,
    );
  }
  if (actorId === req.requestedBy) {
    throw new ApprovalError(
      "Self-approval dilarang: pemohon tidak boleh menyetujui sendiri.",
    );
  }
  const expected = req.chain[req.level].approverId;
  if (actorId !== expected) {
    throw new ApprovalError(
      `${actorId} bukan penyetuju saat ini untuk request ini.`,
    );
  }
  const event: ApprovalEvent = {
    type,
    actorId,
    level: req.level,
    note,
    at: now(),
  };
  if (type === "rejected") {
    return deepFreeze({
      ...req,
      status: "rejected" as ApprovalStatus,
      events: [...req.events, deepFreeze(event)],
    });
  }
  const last = req.level === req.chain.length - 1;
  return deepFreeze({
    ...req,
    status: last ? ("approved" as ApprovalStatus) : "pending",
    level: last ? req.level : req.level + 1,
    events: [...req.events, deepFreeze(event)],
  });
}

export function approve(
  req: ApprovalRequest,
  actorId: string,
  note?: string,
): ApprovalRequest {
  return act(req, "approved", actorId, note);
}

export function reject(
  req: ApprovalRequest,
  actorId: string,
  note?: string,
): ApprovalRequest {
  return act(req, "rejected", actorId, note);
}

/**
 * Org-scoped upsert by (organizationId, requestId); works against either
 * the pool `db` or an open transaction `tx`.
 */
export async function saveApprovalRequest(
  organizationId: string,
  req: ApprovalRequest,
  exec: DbExecutor = db,
): Promise<{ id: string }> {
  const [row] = await exec
    .insert(approvalRequests)
    .values({ requestId: req.requestId, organizationId, state: req })
    .onConflictDoUpdate({
      target: [approvalRequests.organizationId, approvalRequests.requestId],
      set: { state: req },
    })
    .returning();
  return { id: row.id };
}

export async function getApprovalRequest(
  organizationId: string,
  requestId: string,
  exec: DbExecutor = db,
): Promise<ApprovalRequest | null> {
  const rows = await exec
    .select({ state: approvalRequests.state })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.requestId, requestId),
        eq(approvalRequests.organizationId, organizationId),
      ),
    )
    .limit(1);
  return rows[0]?.state ?? null;
}

/**
 * Lookup per approval_requests.id (uuid PK), dipakai FK dari
 * leave_requests.approvalId. Org mismatch throws: callers route by
 * approvalId from form data, so a cross-org id must not resolve.
 */
export async function getApprovalRequestByRowId(
  organizationId: string,
  rowId: string,
  exec: DbExecutor = db,
): Promise<ApprovalRequest> {
  const rows = await exec
    .select({ state: approvalRequests.state })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.id, rowId),
        eq(approvalRequests.organizationId, organizationId),
      ),
    )
    .limit(1);
  if (!rows[0]) throw new ApprovalNotFoundError();
  return rows[0].state;
}

/**
 * Transactional variant: locks the approval row (SELECT ... FOR UPDATE)
 * so two concurrent approve/reject actors serialize — the loser sees the
 * terminal state and the engine rejects the second decision instead of
 * silently overwriting it (bughunt hr-payroll: double-decision race).
 */
export async function getApprovalRequestByRowIdForUpdate(
  organizationId: string,
  rowId: string,
  tx: DbExecutor,
): Promise<{ id: string; state: ApprovalRequest }> {
  const rows = await tx
    .select({ id: approvalRequests.id, state: approvalRequests.state })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.id, rowId),
        eq(approvalRequests.organizationId, organizationId),
      ),
    )
    .limit(1)
    .for("update");
  if (!rows[0]) throw new ApprovalNotFoundError();
  return rows[0];
}
