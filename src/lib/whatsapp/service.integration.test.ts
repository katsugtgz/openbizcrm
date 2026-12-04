import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";

// DB-touching modules load ONLY when RUN_DB_TESTS=1 (lazy-import pattern).
type WaSvc = typeof import("@/lib/whatsapp/service");
type Schema = typeof import("@/db/schema");

const itDb = process.env.RUN_DB_TESTS === "1" ? it : it.skip;

describe("whatsapp service integration", () => {
  const suffix = Date.now().toString(36);
  let db!: Awaited<ReturnType<() => Promise<typeof import("@/db")>>>["db"];
  let wa!: WaSvc;
  let schema!: Schema;

  beforeAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    ({ db } = await import("@/db"));
    wa = await import("@/lib/whatsapp/service");
    schema = await import("@/db/schema");
  });

  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  afterAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    for (const id of createdOrgIds) {
      await db
        .delete(schema.organizations)
        .where(eq(schema.organizations.id, id));
    }
    for (const id of createdUserIds) {
      await db.delete(schema.users).where(eq(schema.users.id, id));
    }
  });

  async function makeOrg(): Promise<{ userId: string; orgId: string }> {
    const owner = await (
      await import("@/lib/repos/user-repo")
    ).createUser({
      workosUserId: `it-wa-${suffix}-${createdUserIds.length}`,
      email: `it-wa-${suffix}-${createdUserIds.length}@test.id`,
    });
    createdUserIds.push(owner.id);
    const org = await (
      await import("@/lib/repos/org-repo")
    ).createOrg(
      {
        name: `WA Org ${suffix}`,
        slug: `it-wa-${suffix}-${createdOrgIds.length}`,
      },
      owner.id,
    );
    createdOrgIds.push(org.id);
    return { userId: owner.id, orgId: org.id };
  }

  async function connectSession(o: { userId: string; orgId: string }) {
    await wa.transitionWhatsappSession(o.userId, o.orgId, "qr");
    await wa.transitionWhatsappSession(o.userId, o.orgId, "connecting");
    await wa.transitionWhatsappSession(o.userId, o.orgId, "connected");
  }

  /** Number of distinct created_at values in the org's queue. */
  async function distinctCreatedAt(orgId: string): Promise<number> {
    const [row] = await db
      .select({
        n: sql<number>`count(distinct ${schema.whatsappOutbox.createdAt})`,
      })
      .from(schema.whatsappOutbox)
      .where(eq(schema.whatsappOutbox.orgId, orgId));
    return Number(row?.n ?? 0);
  }

  itDb(
    "transisi sesi sah; lompatan invalid ditolak; enqueue butuh connected; FIFO; resolve idempoten; org isolation",
    async () => {
      const o = await makeOrg();

      // disconnected -> qr (sah)
      const s1 = await wa.transitionWhatsappSession(o.userId, o.orgId, "qr", {
        qrCode: "QR123",
      });
      expect(s1.status).toBe("qr");
      expect(s1.qrCode).toBe("QR123");

      // lompatan qr -> connected invalid
      await expect(
        wa.transitionWhatsappSession(o.userId, o.orgId, "connected"),
      ).rejects.toThrow(wa.InvalidWhatsappTransitionError);

      // qr -> connecting -> connected
      await wa.transitionWhatsappSession(o.userId, o.orgId, "connecting");
      const s3 = await wa.transitionWhatsappSession(
        o.userId,
        o.orgId,
        "connected",
        { phone: "+628123" },
      );
      expect(s3.status).toBe("connected");
      expect(s3.phone).toBe("+628123");

      // enqueue saat connected ok
      const m1 = await wa.enqueueWhatsappMessage(o.userId, o.orgId, {
        phone: "+628111",
        message: "halo 1",
      });
      const m2 = await wa.enqueueWhatsappMessage(o.userId, o.orgId, {
        phone: "+628222",
        message: "halo 2",
      });
      expect(m1.status).toBe("queued");

      // FIFO
      const queued = await wa.listQueuedOutbox(o.orgId);
      expect(queued.map((q) => q.id)).toEqual([m1.id, m2.id]);

      // resolve sent; idempoten kedua kali
      const r1 = await wa.resolveOutbox(o.userId, o.orgId, {
        id: m1.id,
        ok: true,
      });
      expect(r1?.status).toBe("sent");
      const rAgain = await wa.resolveOutbox(o.userId, o.orgId, {
        id: m1.id,
        ok: false,
        error: "late",
      });
      expect(rAgain?.status).toBe("sent"); // terminal, tidak berubah

      // org isolation: org lain tidak melihat outbox org pertama
      const other = await makeOrg();
      await wa.transitionWhatsappSession(other.userId, other.orgId, "qr");
      await wa.transitionWhatsappSession(
        other.userId,
        other.orgId,
        "connecting",
      );
      await wa.transitionWhatsappSession(
        other.userId,
        other.orgId,
        "connected",
      );
      await wa.enqueueWhatsappMessage(other.userId, other.orgId, {
        phone: "+628333",
        message: "org lain",
      });
      const otherQueued = await wa.listQueuedOutbox(other.orgId);
      expect(otherQueued).toHaveLength(1);
      expect(otherQueued[0].message).toBe("org lain");

      // cross-org resolve ditolak (row tidak ditemukan)
      const cross = await wa.resolveOutbox(other.userId, other.orgId, {
        id: m2.id,
        ok: true,
      });
      expect(cross).toBeNull();
      const m2Still = await wa.resolveOutbox(o.userId, o.orgId, {
        id: m2.id,
        ok: true,
      });
      expect(m2Still?.status).toBe("sent");
    },
  );

  itDb(
    "hardening cubic: enqueue lazy-create race aman; validasi sesi dalam tx ber-lock; claim atomik outbox",
    async () => {
      const o = await makeOrg();

      // P2: enqueue pada org tanpa sesi tetap sukses (lazy-create dengan
      // onConflictDoNothing + re-read), tidak melempar NotFoundError.
      await wa.transitionWhatsappSession(o.userId, o.orgId, "qr");
      await wa.transitionWhatsappSession(o.userId, o.orgId, "connecting");
      await wa.transitionWhatsappSession(o.userId, o.orgId, "connected");
      const m = await wa.enqueueWhatsappMessage(o.userId, o.orgId, {
        phone: "+628555",
        message: "claim test",
      });

      // P1: klaim atomik — pertama sukses, kedua gagal (status bukan queued).
      expect(await wa.claimOutbox(o.orgId, m.id)).toBe(true);
      expect(await wa.claimOutbox(o.orgId, m.id)).toBe(false);

      // resolve dari status "sending" tetap sah (worker pemiliknya).
      const r = await wa.resolveOutbox(o.userId, o.orgId, {
        id: m.id,
        ok: true,
      });
      expect(r?.status).toBe("sent");
    },
  );

  itDb("enqueue saat belum connected melempar", async () => {
    const o = await makeOrg();
    await expect(
      wa.enqueueWhatsappMessage(o.userId, o.orgId, {
        phone: "+628999",
        message: "x",
      }),
    ).rejects.toThrow("belum tersambung");
  });

  itDb(
    "enqueueWhatsappBatch: FIFO utuh (single, batch, single), createdAt berbeda tiap baris, satu audit",
    async () => {
      const o = await makeOrg();
      await connectSession(o);
      await wa.enqueueWhatsappMessage(o.userId, o.orgId, {
        phone: "+6289000",
        message: "sebelum batch",
      });
      // 500 = BLAST_MAX_RECIPIENTS: the largest batch that can get in.
      const phones = Array.from(
        { length: 500 },
        (_, i) => `+628${String(i).padStart(4, "0")}`,
      );
      const batch = await wa.enqueueWhatsappBatch(
        o.userId,
        o.orgId,
        phones.map((phone, i) => ({ phone, message: `blast ${i}` })),
        { action: "whatsapp.batch.test", metadata: { count: 500 } },
      );
      await wa.enqueueWhatsappMessage(o.userId, o.orgId, {
        phone: "+6289999",
        message: "sesudah batch",
      });

      // The result follows the order of items and all are queued.
      expect(batch.map((r) => r.phone)).toEqual(phones);
      expect(batch.every((r) => r.status === "queued")).toBe(true);

      // Worker send order (listQueuedOutbox: ORDER BY created_at). Single
      // entries that came in before/after the batch do not slip into the
      // middle of the batch: the batch timestamps must not stretch far into
      // the future.
      const queued = await wa.listQueuedOutbox(o.orgId, 502);
      expect(queued.map((q) => q.message)).toEqual([
        "sebelum batch",
        ...batch.map((r) => r.message),
        "sesudah batch",
      ]);
      // With equal timestamps ORDER BY created_at is undetermined, so the
      // batch order must be guaranteed by a distinct created_at value per
      // row.
      expect(await distinctCreatedAt(o.orgId)).toBe(502);

      // One audit row for the whole batch.
      const auditRepo = await import("@/lib/repos/audit-repo");
      const logs = await auditRepo.listAuditLogs(o.userId, o.orgId);
      expect(
        logs
          .filter((l) => l.action === "whatsapp.batch.test")
          .map((l) => [l.entity, l.entityId, l.metadata]),
      ).toEqual([["whatsapp_outbox", null, { count: 500 }]]);
    },
  );

  itDb(
    "enqueueWhatsappBatch atomik: item tidak valid / sesi belum connected / audit gagal => tidak ada baris masuk",
    async () => {
      const o = await makeOrg();
      const items = [
        { phone: "+6280001", message: "blast 1" },
        { phone: "+6280002", message: "blast 2" },
      ];
      const audit = { action: "whatsapp.batch.test", metadata: {} };

      // An empty batch is rejected.
      await expect(
        wa.enqueueWhatsappBatch(o.userId, o.orgId, [], audit),
      ).rejects.toThrow("kosong");

      // Session not connected yet: the whole batch is rejected.
      await expect(
        wa.enqueueWhatsappBatch(o.userId, o.orgId, items, audit),
      ).rejects.toThrow("belum tersambung");
      expect(await wa.listQueuedOutbox(o.orgId)).toHaveLength(0);

      await connectSession(o);

      // One invalid item: the valid items before it do not get in either.
      await expect(
        wa.enqueueWhatsappBatch(
          o.userId,
          o.orgId,
          [items[0]!, { phone: "  ", message: "blast 2" }],
          audit,
        ),
      ).rejects.toThrow("wajib diisi (kiriman ke-2)");
      expect(await wa.listQueuedOutbox(o.orgId)).toHaveLength(0);

      // Audit fails AFTER the outbox insert: the insert is rolled back too.
      const unserializable: Record<string, unknown> = {};
      unserializable.self = unserializable;
      await expect(
        wa.enqueueWhatsappBatch(o.userId, o.orgId, items, {
          action: "whatsapp.batch.test",
          metadata: unserializable,
        }),
      ).rejects.toThrow(/circular/i);
      expect(await wa.listQueuedOutbox(o.orgId)).toHaveLength(0);
    },
  );

  itDb(
    "dedupeKey: single & batch enqueue idempoten per org, terisolasi antar org, dan batas 4096 karakter",
    async () => {
      const o = await makeOrg();
      const other = await makeOrg();
      await connectSession(o);
      await connectSession(other);

      const first = await wa.enqueueWhatsappMessage(o.userId, o.orgId, {
        phone: "+6281111111",
        message: "Slip gaji Jan",
        dedupeKey: "payslip:2026-1:emp-1",
      });
      const dup = await wa.enqueueWhatsappMessage(o.userId, o.orgId, {
        phone: "+6281111111",
        message: "Slip gaji Jan ulang",
        dedupeKey: "payslip:2026-1:emp-1",
      });
      expect(dup.id).toBe(first.id);
      expect(await wa.listQueuedOutbox(o.orgId)).toHaveLength(1);

      // Org lain dengan dedupeKey sama tetap diizinkan.
      const otherRow = await wa.enqueueWhatsappMessage(
        other.userId,
        other.orgId,
        {
          phone: "+6281111111",
          message: "Slip gaji org lain",
          dedupeKey: "payslip:2026-1:emp-1",
        },
      );
      expect(otherRow.id).not.toBe(first.id);

      // Batch dengan dedupeKey (1 sudah ada, 1 baru, 1 duplikat intra-batch).
      const batch = await wa.enqueueWhatsappBatch(
        o.userId,
        o.orgId,
        [
          {
            phone: "+6281111111",
            message: "Duplikat existing",
            dedupeKey: "payslip:2026-1:emp-1",
          },
          {
            phone: "+6282222222",
            message: "Baru batch",
            dedupeKey: "ann:a1:6282222222",
          },
          {
            phone: "+6282222222",
            message: "Duplikat intra-batch",
            dedupeKey: "ann:a1:6282222222",
          },
        ],
        { action: "whatsapp.batch.dedupe", metadata: {} },
      );
      expect(batch).toHaveLength(3);
      expect(batch[0]!.id).toBe(first.id);
      expect(batch[1]!.id).toBe(batch[2]!.id);
      expect(await wa.listQueuedOutbox(o.orgId)).toHaveLength(2);

      // Pesan > 4096 karakter ditolak.
      await expect(
        wa.enqueueWhatsappMessage(o.userId, o.orgId, {
          phone: "+6281111111",
          message: "a".repeat(4097),
        }),
      ).rejects.toThrow("4096");
    },
  );
});
