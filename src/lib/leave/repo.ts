/**
 * Wave 1 compatibility barrel for untouched Wave 2 callers
 * (`dashboard/page.tsx`, `kpi-aggregates.test.ts`, `safe-redirect-error.test.ts`).
 * Wave 2 deletes this file.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { approvalRequests } from "@/db/schema";
import { requireOrgRole } from "@/lib/org-scope";
import type { ApprovalRequest } from "@/lib/approval";
import { InsufficientBalanceError } from "./service";

export {
  InsufficientBalanceError,
  countPendingLeaves,
  listLeaveRequests,
} from "./service";

/** @deprecated Wave 1 compat shim for kpi-aggregates.test.ts; Wave 2 removes this. */
export async function getLeaveState(
  userId: string,
  orgId: string,
  approvalId: string,
): Promise<ApprovalRequest | null> {
  await requireOrgRole(userId, orgId, "member");
  const rows = await db
    .select({ state: approvalRequests.state })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.id, approvalId),
        eq(approvalRequests.organizationId, orgId),
      ),
    )
    .limit(1);
  return rows[0]?.state ?? null;
}

/** @deprecated Wave 1 compat marker for safe-redirect-error.test.ts; Wave 2 updates that test to service.ts. */
export function formatInsufficientBalanceError(
  label: "cuti" | "izin",
  days: number,
  existing: { cutiRemaining: number; izinRemaining: number },
  field: "cutiRemaining" | "izinRemaining",
): InsufficientBalanceError {
  return new InsufficientBalanceError(
    `Sisa ${label} tidak cukup (butuh ${days}, sisa ${existing[field]}).`,
  );
}
