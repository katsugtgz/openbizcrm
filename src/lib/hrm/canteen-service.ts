import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  approvalRequests,
  canteenClaims,
  canteenMenus,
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

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validateMenuPrice(price: number): number {
  return assertSafeAmount(price, "Harga menu");
}

export function validateMenuInput(input: {
  name: string;
  price: number;
  isAvailable?: boolean;
}) {
  const name = input.name.trim();
  if (!name) {
    throw new ValidationError("Nama menu kantin wajib diisi.");
  }
  if (name.length > 120) {
    throw new ValidationError("Nama menu maksimal 120 karakter.");
  }
  const price = validateMenuPrice(input.price);
  return {
    name,
    price,
    isAvailable: input.isAvailable ?? true,
  };
}

export function resolveMealClaimInput(
  menu: { name: string; price: number; isAvailable: boolean } | null,
  customItemName?: string | null,
  customAmount?: number | null,
): { itemName: string; amount: number } {
  if (menu) {
    if (!menu.isAvailable) {
      throw new ValidationError("Menu kantin ini sedang tidak tersedia.");
    }
    return {
      itemName: menu.name,
      amount: validateMenuPrice(menu.price),
    };
  }
  const itemName = customItemName?.trim() ?? "";
  if (!itemName) {
    throw new ValidationError("Pilih menu atau isi nama makanan.");
  }
  if (itemName.length > 120) {
    throw new ValidationError("Nama makanan maksimal 120 karakter.");
  }
  if (customAmount === null || customAmount === undefined) {
    throw new ValidationError("Nominal klaim makan wajib diisi.");
  }
  const amount = validateMenuPrice(customAmount);
  return { itemName, amount };
}

function assertDate(value: string): string {
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed)) {
    throw new ValidationError("Tanggal klaim harus berformat YYYY-MM-DD.");
  }
  const d = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== trimmed) {
    throw new ValidationError("Tanggal klaim tidak valid.");
  }
  return trimmed;
}

// ---- DB-backed interfaces ----

export async function listCanteenMenus(orgId: string) {
  assertInternalId("orgId", orgId);
  return db
    .select()
    .from(canteenMenus)
    .where(eq(canteenMenus.orgId, orgId))
    .orderBy(canteenMenus.name);
}

export async function createCanteenMenu(
  actorId: string,
  orgId: string,
  input: { name: string; price: number; isAvailable?: boolean },
) {
  await requireOrgRole(actorId, orgId, "admin");
  const validated = validateMenuInput(input);
  const [row] = await db
    .insert(canteenMenus)
    .values({
      orgId,
      name: validated.name,
      price: validated.price,
      isAvailable: validated.isAvailable,
    })
    .returning();

  await recordAudit({
    orgId,
    userId: actorId,
    action: "hrm.canteen.menu.create",
    entity: "canteen_menu",
    entityId: row.id,
    metadata: { name: validated.name, price: validated.price },
  });

  return row;
}

export async function toggleCanteenMenuAvailability(
  actorId: string,
  orgId: string,
  menuId: string,
  isAvailable: boolean,
) {
  await requireOrgRole(actorId, orgId, "admin");
  if (!isUuid(menuId)) {
    throw new ValidationError("ID menu tidak valid.");
  }
  const [updated] = await db
    .update(canteenMenus)
    .set({ isAvailable })
    .where(and(eq(canteenMenus.id, menuId), eq(canteenMenus.orgId, orgId)))
    .returning();
  if (!updated) {
    throw new NotFoundError("Menu kantin tidak ditemukan.");
  }
  await recordAudit({
    orgId,
    userId: actorId,
    action: "hrm.canteen.menu.toggle",
    entity: "canteen_menu",
    entityId: updated.id,
    metadata: { isAvailable },
  });
  return updated;
}

export interface CanteenClaimItem {
  id: string;
  orgId: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  menuId: string | null;
  itemName: string;
  amount: number;
  claimDate: string;
  approvalId: string | null;
  status: ApprovalRequest["status"];
  currentApproverId: string | null;
  createdAt: Date;
}

export async function listCanteenClaims(
  userId: string,
  orgId: string,
  opts?: { limit?: number },
): Promise<CanteenClaimItem[]> {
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
  }

  const rows = await db
    .select({
      claim: canteenClaims,
      employeeName: employees.name,
      employeeNo: employees.employeeNo,
      state: approvalRequests.state,
    })
    .from(canteenClaims)
    .innerJoin(
      employees,
      and(
        eq(employees.id, canteenClaims.employeeId),
        eq(employees.orgId, orgId),
      ),
    )
    .leftJoin(
      approvalRequests,
      and(
        eq(approvalRequests.id, canteenClaims.approvalId),
        eq(approvalRequests.organizationId, orgId),
      ),
    )
    .where(eq(canteenClaims.orgId, orgId))
    .orderBy(desc(canteenClaims.claimDate), desc(canteenClaims.createdAt))
    .limit(limit);

  const items: CanteenClaimItem[] = [];
  for (const r of rows) {
    const cs = r.state ? currentState(r.state) : null;
    const status = cs?.status ?? "pending";
    const currentApproverId = cs?.currentApproverId ?? null;
    if (
      !isAdmin &&
      r.claim.employeeId !== ownEmployeeId &&
      currentApproverId !== userId
    ) {
      continue;
    }
    items.push({
      id: r.claim.id,
      orgId: r.claim.orgId,
      employeeId: r.claim.employeeId,
      employeeName: r.employeeName,
      employeeNo: r.employeeNo,
      menuId: r.claim.menuId,
      itemName: r.claim.itemName,
      amount: r.claim.amount,
      claimDate: r.claim.claimDate,
      approvalId: r.claim.approvalId,
      status,
      currentApproverId,
      createdAt: r.claim.createdAt,
    });
  }
  return items;
}

export async function claimMeal(
  userId: string,
  orgId: string,
  input: {
    menuId?: string | null;
    itemName?: string | null;
    amount?: number | null;
    claimDate: string;
    approverId: string;
    employeeId?: string;
  },
) {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const claimDate = assertDate(input.claimDate);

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

  let menuRow: {
    id: string;
    name: string;
    price: number;
    isAvailable: boolean;
  } | null = null;
  const menuId = input.menuId?.trim() || null;
  if (menuId) {
    if (!isUuid(menuId)) {
      throw new ValidationError("ID menu tidak valid.");
    }
    const [found] = await db
      .select({
        id: canteenMenus.id,
        name: canteenMenus.name,
        price: canteenMenus.price,
        isAvailable: canteenMenus.isAvailable,
      })
      .from(canteenMenus)
      .where(and(eq(canteenMenus.id, menuId), eq(canteenMenus.orgId, orgId)))
      .limit(1);
    if (!found) {
      throw new NotFoundError("Menu kantin tidak ditemukan.");
    }
    menuRow = found;
  }

  const resolved = resolveMealClaimInput(menuRow, input.itemName, input.amount);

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
        "Tidak dapat mengajukan klaim makan untuk karyawan lain.",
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
    const requestId = `canteen-${crypto.randomUUID()}`;
    const approvalReq = createApproval({
      requestId,
      requestedBy: userId,
      chain: [{ approverId: input.approverId }],
    });
    const savedApproval = await saveApprovalRequestTx(tx, orgId, approvalReq);

    const [created] = await tx
      .insert(canteenClaims)
      .values({
        orgId,
        employeeId,
        menuId: menuRow?.id ?? null,
        itemName: resolved.itemName,
        amount: resolved.amount,
        claimDate,
        approvalId: savedApproval.id,
      })
      .returning();

    await recordAudit(
      {
        orgId,
        userId,
        action: "hrm.canteen.claim",
        entity: "canteen_claim",
        entityId: created.id,
        metadata: {
          itemName: resolved.itemName,
          amount: resolved.amount,
          claimDate,
        },
      },
      tx,
    );

    return { claim: created, approvalRequestId: approvalReq.requestId };
  });
}

export async function actCanteenClaim(
  actorId: string,
  orgId: string,
  claimId: string,
  action: "approve" | "reject",
  note?: string,
): Promise<{ status: "approved" | "rejected" | "pending"; id: string }> {
  await requireOrgRole(actorId, orgId, "member");
  if (!isUuid(claimId)) {
    throw new ValidationError("ID klaim kantin tidak valid.");
  }

  return db.transaction(async (tx) => {
    const [claim] = await tx
      .select()
      .from(canteenClaims)
      .where(and(eq(canteenClaims.id, claimId), eq(canteenClaims.orgId, orgId)))
      .limit(1);

    if (!claim || !claim.approvalId) {
      throw new NotFoundError("Klaim kantin tidak ditemukan.");
    }

    const { state: stored } = await getApprovalRequestByRowIdForUpdate(
      tx,
      orgId,
      claim.approvalId,
    );
    const next =
      action === "approve"
        ? approve(stored, actorId, note)
        : reject(stored, actorId, note);
    await saveApprovalRequestTx(tx, orgId, next);
    const cs = currentState(next);

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: `hrm.canteen.${action}`,
        entity: "canteen_claim",
        entityId: claim.id,
        metadata: { status: cs.status },
      },
      tx,
    );

    return { status: cs.status, id: claim.id };
  });
}
