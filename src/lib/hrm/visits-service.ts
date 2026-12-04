import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { employees, fieldVisits } from "@/db/schema";
import {
  hasRole,
  NotFoundError,
  OrgScopeError,
  requireOrgRole,
} from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";
import { recordAudit } from "@/lib/repos/audit-repo";
import { isUuid } from "@/app/api/_lib/guards";

// ---- Pure validation interfaces ----

function parseCoordValue(
  raw: number | string | null | undefined,
): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : Number.NaN;
  }
  return Number.isFinite(raw) ? raw : Number.NaN;
}

export function validateCoordinates(
  latitude?: number | string | null,
  longitude?: number | string | null,
): { latitude: string | null; longitude: string | null } {
  const lat = parseCoordValue(latitude);
  const lon = parseCoordValue(longitude);

  if (lat === null && lon === null) {
    return { latitude: null, longitude: null };
  }
  if (lat === null || lon === null) {
    throw new ValidationError(
      "Latitude dan longitude harus diisi keduanya (atau dikosongkan keduanya).",
    );
  }
  if (Number.isNaN(lat) || lat < -90 || lat > 90) {
    throw new ValidationError("Latitude harus angka valid antara -90 dan 90.");
  }
  if (Number.isNaN(lon) || lon < -180 || lon > 180) {
    throw new ValidationError(
      "Longitude harus angka valid antara -180 dan 180.",
    );
  }
  return {
    latitude: lat.toFixed(6),
    longitude: lon.toFixed(6),
  };
}

export interface NormalizedVisitInput {
  clientName: string;
  locationLabel: string;
  latitude: string | null;
  longitude: string | null;
  notes: string | null;
}

export function normalizeVisitInput(input: {
  clientName: string;
  locationLabel: string;
  latitude?: number | string | null;
  longitude?: number | string | null;
  notes?: string | null;
}): NormalizedVisitInput {
  const clientName = input.clientName.trim();
  if (!clientName) {
    throw new ValidationError("Nama klien / tujuan kunjungan wajib diisi.");
  }
  if (clientName.length > 150) {
    throw new ValidationError("Nama klien maksimal 150 karakter.");
  }

  const locationLabel = input.locationLabel.trim();
  if (!locationLabel) {
    throw new ValidationError("Nama / alamat lokasi kunjungan wajib diisi.");
  }
  if (locationLabel.length > 200) {
    throw new ValidationError("Label lokasi maksimal 200 karakter.");
  }

  const coords = validateCoordinates(input.latitude, input.longitude);

  const notesRaw = input.notes?.trim() ?? "";
  if (notesRaw.length > 1000) {
    throw new ValidationError("Catatan kunjungan maksimal 1000 karakter.");
  }

  return {
    clientName,
    locationLabel,
    latitude: coords.latitude,
    longitude: coords.longitude,
    notes: notesRaw || null,
  };
}

// ---- DB-backed interfaces ----

export interface FieldVisitItem {
  id: string;
  orgId: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  clientName: string;
  locationLabel: string;
  latitude: string | null;
  longitude: string | null;
  visitedAt: Date;
  notes: string | null;
  createdAt: Date;
}

export async function listFieldVisits(
  userId: string,
  orgId: string,
  opts?: { employeeId?: string; limit?: number },
): Promise<FieldVisitItem[]> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const isAdmin = hasRole(role, "admin");
  const limit = Math.min(Math.max(opts?.limit ?? 300, 1), 1000);

  let filterEmployeeId = opts?.employeeId;
  if (filterEmployeeId && !isUuid(filterEmployeeId)) {
    throw new ValidationError("ID karyawan tidak valid.");
  }

  if (!isAdmin) {
    const [own] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    if (!own) return [];
    filterEmployeeId = own.id;
  }

  const conds = [eq(fieldVisits.orgId, orgId)];
  if (filterEmployeeId) {
    conds.push(eq(fieldVisits.employeeId, filterEmployeeId));
  }

  return db
    .select({
      id: fieldVisits.id,
      orgId: fieldVisits.orgId,
      employeeId: fieldVisits.employeeId,
      employeeName: employees.name,
      employeeNo: employees.employeeNo,
      clientName: fieldVisits.clientName,
      locationLabel: fieldVisits.locationLabel,
      latitude: fieldVisits.latitude,
      longitude: fieldVisits.longitude,
      visitedAt: fieldVisits.visitedAt,
      notes: fieldVisits.notes,
      createdAt: fieldVisits.createdAt,
    })
    .from(fieldVisits)
    .innerJoin(
      employees,
      and(eq(employees.id, fieldVisits.employeeId), eq(employees.orgId, orgId)),
    )
    .where(and(...conds))
    .orderBy(desc(fieldVisits.visitedAt), desc(fieldVisits.createdAt))
    .limit(limit);
}

export async function logFieldVisit(
  userId: string,
  orgId: string,
  input: {
    clientName: string;
    locationLabel: string;
    latitude?: number | string | null;
    longitude?: number | string | null;
    notes?: string | null;
    employeeId?: string;
    visitedAt?: Date;
  },
) {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const normalized = normalizeVisitInput(input);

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
        "Tidak dapat mencatat kunjungan untuk karyawan lain.",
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

  const [row] = await db
    .insert(fieldVisits)
    .values({
      orgId,
      employeeId,
      clientName: normalized.clientName,
      locationLabel: normalized.locationLabel,
      latitude: normalized.latitude,
      longitude: normalized.longitude,
      notes: normalized.notes,
      ...(input.visitedAt ? { visitedAt: input.visitedAt } : {}),
    })
    .returning();

  await recordAudit({
    orgId,
    userId,
    action: "hrm.visit.log",
    entity: "field_visit",
    entityId: row.id,
    metadata: {
      clientName: normalized.clientName,
      locationLabel: normalized.locationLabel,
      hasCoords: Boolean(normalized.latitude && normalized.longitude),
    },
  });

  return row;
}
