"use server";

import { runAction, type ActionResult } from "@/lib/action-gate";
import { issuePenalty } from "@/lib/penalty/service";

export type { ActionResult };

export async function issuePenaltyAction(
  formData: FormData,
): Promise<ActionResult> {
  const employeeId = String(formData.get("employeeId") ?? "").trim();
  const severity = String(formData.get("severity") ?? "").trim();
  const points = Number(String(formData.get("points") ?? "").trim());
  const reason = String(formData.get("reason") ?? "");
  const note = String(formData.get("note") ?? "");
  return runAction(
    { scope: "penalti", revalidate: "/penalti" },
    async ({ userId, orgId }) => {
      await issuePenalty(userId, orgId, {
        employeeId,
        severity,
        points,
        reason,
        note,
      });
    },
  );
}
