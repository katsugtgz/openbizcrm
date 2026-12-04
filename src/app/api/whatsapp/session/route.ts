/**
 * GET & POST /api/whatsapp/session
 * Menampilkan status sesi WhatsApp organisasi (termasuk payload QR) dan
 * menangani aksi admin (`request_qr`, `disconnect`).
 *
 * CATATAN KEAMANAN & BUNDLE: Route ini hanya memakai @/lib/whatsapp/service
 * (DB + state machine). Modul `baileys` dan `worker.ts` TIDAK PERNAH diimpor
 * ke bundle Next.js.
 */
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import {
  requireSession,
  transitionWhatsappSession,
} from "@/lib/whatsapp/service";
import type { WhatsappSession } from "@/db/schema";
import {
  checkRateLimit,
  isAllowedOrigin,
  toDomainErrorResponse,
} from "@/app/api/_lib/guards";

const WA_SESSION_RATE_LIMIT = 20;
const WA_SESSION_RATE_WINDOW_MS = 60_000;

export interface WaSessionApiPayload {
  status: WhatsappSession["status"];
  qrCode: string | null;
  phone: string | null;
  updatedAt: string;
  workerConfigured: boolean;
  workerHint: string;
}

function resolveWorkerStatus(): {
  workerConfigured: boolean;
  workerHint: string;
} {
  const hasAuthDir = Boolean(process.env.WA_AUTH_DIR?.trim());
  const hasWorkerUser = Boolean(process.env.WORKER_USER_ID?.trim());
  const workerConfigured = hasAuthDir && hasWorkerUser;
  const workerHint = workerConfigured
    ? "Worker WhatsApp terkonfigurasi. Klik Mulai Pairing QR lalu pindai QR dari aplikasi WhatsApp."
    : "Worker WhatsApp (WA_AUTH_DIR / WORKER_USER_ID) belum dikonfigurasi di server ini. Jalankan worker `bun run wa:worker` di host persisten untuk memunculkan QR pairing.";
  return { workerConfigured, workerHint };
}

function serializeSession(row: WhatsappSession): WaSessionApiPayload {
  const { workerConfigured, workerHint } = resolveWorkerStatus();
  return {
    status: row.status,
    qrCode: row.qrCode,
    phone: row.phone,
    updatedAt:
      row.updatedAt instanceof Date
        ? row.updatedAt.toISOString()
        : new Date(row.updatedAt).toISOString(),
    workerConfigured,
    workerHint,
  };
}

export async function GET() {
  const user = await session.getSession();
  if (!user) {
    return Response.json({ error: "Belum masuk." }, { status: 401 });
  }
  const ids = await resolveSessionIds(user);
  if (!ids) {
    return Response.json({ error: "Akses ditolak." }, { status: 403 });
  }
  try {
    await requireOrgRole(ids.userId, ids.orgId, "admin");
    const row = await requireSession(ids.orgId);
    return Response.json(serializeSession(row), {
      headers: { "Cache-Control": "no-store, private" },
    });
  } catch (e) {
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    console.error("WA session GET error:", e);
    return Response.json(
      { error: "Terjadi kesalahan server." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  if (!isAllowedOrigin(request)) {
    return Response.json({ error: "Akses ditolak." }, { status: 403 });
  }
  const user = await session.getSession();
  if (!user) {
    return Response.json({ error: "Belum masuk." }, { status: 401 });
  }
  const ids = await resolveSessionIds(user);
  if (!ids) {
    return Response.json({ error: "Akses ditolak." }, { status: 403 });
  }
  try {
    await requireOrgRole(ids.userId, ids.orgId, "admin");
  } catch (e) {
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    throw e;
  }

  const throttle = checkRateLimit(
    `wa-session:${ids.userId}`,
    WA_SESSION_RATE_LIMIT,
    WA_SESSION_RATE_WINDOW_MS,
  );
  if (!throttle.ok) {
    return Response.json(
      { error: "Terlalu banyak permintaan. Coba lagi." },
      {
        status: 429,
        headers: { "Retry-After": String(throttle.retryAfterSec) },
      },
    );
  }

  let action: string;
  try {
    const body = (await request.json()) as { action?: unknown };
    action = typeof body.action === "string" ? body.action.trim() : "";
  } catch {
    return Response.json({ error: "Body JSON tidak valid." }, { status: 400 });
  }
  if (action !== "request_qr" && action !== "disconnect") {
    return Response.json(
      { error: "Aksi tidak valid. Gunakan request_qr atau disconnect." },
      { status: 400 },
    );
  }

  try {
    let row: WhatsappSession;
    if (action === "disconnect") {
      row = await transitionWhatsappSession(
        ids.userId,
        ids.orgId,
        "disconnected",
      );
    } else {
      const current = await requireSession(ids.orgId);
      row =
        current.status === "disconnected"
          ? await transitionWhatsappSession(ids.userId, ids.orgId, "qr")
          : current;
    }
    return Response.json(serializeSession(row), {
      headers: { "Cache-Control": "no-store, private" },
    });
  } catch (e) {
    const mapped = toDomainErrorResponse(e);
    if (mapped) return mapped;
    console.error("WA session POST error:", e);
    return Response.json(
      { error: "Terjadi kesalahan server." },
      { status: 500 },
    );
  }
}
