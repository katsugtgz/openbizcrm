import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  employees,
  organizations,
  users,
  whatsappOutbox,
  whatsappSessions,
} from "@/db/schema";

type ReviewService = typeof import("@/lib/review/service");
type WaService = typeof import("@/lib/whatsapp/service");
type OrgRepo = typeof import("@/lib/repos/org-repo");
type UserRepo = typeof import("@/lib/repos/user-repo");

const itDb = process.env.RUN_DB_TESTS === "1" ? it : it.skip;

describe("createAnnouncement -> notifyAnnouncement integration", () => {
  let db!: Awaited<ReturnType<() => Promise<typeof import("@/db")>>>["db"];
  let reviewSvc!: ReviewService;
  let waSvc!: WaService;
  let createOrg!: OrgRepo["createOrg"];
  let createUser!: UserRepo["createUser"];

  const suffix = Date.now().toString(36);
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    ({ db } = await import("@/db"));
    reviewSvc = await import("@/lib/review/service");
    waSvc = await import("@/lib/whatsapp/service");
    ({ createOrg } = await import("@/lib/repos/org-repo"));
    ({ createUser } = await import("@/lib/repos/user-repo"));
  });

  afterAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    if (createdOrgIds.length > 0) {
      await db
        .delete(organizations)
        .where(inArray(organizations.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  });

  async function setupOrg(opts: {
    waNotifyEnabled: boolean;
    connect: boolean;
  }) {
    const owner = await createUser({
      workosUserId: `ann-wa-${suffix}-${createdUserIds.length}`,
      email: `ann-wa-${suffix}-${createdUserIds.length}@test.local`,
      name: "Owner Ann",
    });
    createdUserIds.push(owner.id);
    const org = await createOrg(
      {
        name: `PT Pengumuman ${suffix}`,
        slug: `ann-wa-${suffix}-${createdOrgIds.length}`,
      },
      owner.id,
    );
    createdOrgIds.push(org.id);
    await db
      .update(organizations)
      .set({ waNotifyEnabled: opts.waNotifyEnabled })
      .where(eq(organizations.id, org.id));
    if (opts.connect) {
      await waSvc.transitionWhatsappSession(owner.id, org.id, "qr");
      await waSvc.transitionWhatsappSession(owner.id, org.id, "connecting");
      await waSvc.transitionWhatsappSession(owner.id, org.id, "connected");
    }
    return { owner, org };
  }

  itDb(
    "tetap membuat pengumuman dengan aman saat WA terputus atau dinonaktifkan",
    async () => {
      const { owner, org } = await setupOrg({
        waNotifyEnabled: true,
        connect: false,
      });
      await db.insert(employees).values({
        orgId: org.id,
        employeeNo: "EMP-A1",
        name: "Budi",
        phone: "081234567890",
        waNotifyOptIn: true,
        baseSalary: 5_000_000,
      });

      const ann = await reviewSvc.createAnnouncement(owner.id, org.id, {
        title: "Pengumuman Offline",
        body: "WA belum nyala tapi tetap tersimpan.",
      });
      expect(ann.id).toBeTruthy();

      const outbox = await db
        .select()
        .from(whatsappOutbox)
        .where(eq(whatsappOutbox.orgId, org.id));
      expect(outbox).toHaveLength(0);
    },
  );

  itDb(
    "mengantrekan outbox hanya untuk karyawan opt-in dengan dedupePrefix ann:<id> saat WA tersambung",
    async () => {
      const { owner, org } = await setupOrg({
        waNotifyEnabled: true,
        connect: true,
      });
      await db.insert(employees).values([
        {
          orgId: org.id,
          employeeNo: "EMP-1",
          name: "OptIn 1",
          phone: "081200001111",
          waNotifyOptIn: true,
          baseSalary: 5_000_000,
        },
        {
          orgId: org.id,
          employeeNo: "EMP-2",
          name: "OptOut",
          phone: "081200002222",
          waNotifyOptIn: false,
          baseSalary: 5_000_000,
        },
        {
          orgId: org.id,
          employeeNo: "EMP-3",
          name: "NoPhone",
          phone: null,
          waNotifyOptIn: true,
          baseSalary: 5_000_000,
        },
        {
          orgId: org.id,
          employeeNo: "EMP-4",
          name: "OptIn 2",
          phone: "+6281200004444",
          waNotifyOptIn: true,
          baseSalary: 5_000_000,
        },
        // H18: resigned & suspended opt-in employees must NOT receive WA announcements
        {
          orgId: org.id,
          employeeNo: "EMP-5",
          name: "Resigned Staff",
          status: "resigned",
          phone: "081200005555",
          waNotifyOptIn: true,
          baseSalary: 5_000_000,
        },
        {
          orgId: org.id,
          employeeNo: "EMP-6",
          name: "Suspended Staff",
          status: "suspended",
          phone: "081200006666",
          waNotifyOptIn: true,
          baseSalary: 5_000_000,
        },
      ]);

      const ann = await reviewSvc.createAnnouncement(owner.id, org.id, {
        title: "Libur Nasional",
        body: "Kantor tutup hari Jumat.",
      });

      const outbox = await db
        .select()
        .from(whatsappOutbox)
        .where(eq(whatsappOutbox.orgId, org.id));
      expect(outbox).toHaveLength(2);
      expect(outbox.map((r) => r.phone).sort()).toEqual([
        "+6281200004444",
        "6281200001111",
      ]);
      // M22: canonical digits-only dedupe key prevents +62/08 duplicate sends
      expect(outbox.map((r) => r.dedupeKey).sort()).toEqual([
        `ann:${ann.id}:6281200001111`,
        `ann:${ann.id}:6281200004444`,
      ]);
      expect(outbox[0]!.message).toContain("*Libur Nasional*");

      // Pastikan status sesi masih connected.
      const [sess] = await db
        .select()
        .from(whatsappSessions)
        .where(eq(whatsappSessions.orgId, org.id));
      expect(sess?.status).toBe("connected");
    },
  );
});
