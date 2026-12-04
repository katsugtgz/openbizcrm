import "dotenv/config";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  announcements,
  attendances,
  auditLogs,
  branches,
  chatConversationMembers,
  chatConversations,
  chatMessages,
  courseCompletions,
  courseMaterials,
  courses,
  crmActivities,
  crmCompanies,
  crmContacts,
  crmDeals,
  crmPipelines,
  crmStages,
  departments,
  driveFiles,
  driveFolders,
  employees,
  invoiceItems,
  invoices,
  journalEntries,
  journalLines,
  leaveBalances,
  leaveRequests,
  organizations,
  orgMemberships,
  payrollRuns,
  payslips,
  positions,
  projects,
  reviewAssignments,
  reviewForms,
  reviewPeriods,
  reviewResponses,
  taskTemplates,
  tasks,
  timesheets,
  users,
} from "@/db/schema";
import { computePayslip } from "@/lib/payroll/engine";
import { DEFAULT_STAGE_NAMES } from "@/lib/repos/crm-repo";
import { seedFinanceAssetsAndBudgets } from "./seed-finance";
import {
  buildSeedOrg2PosProducts,
  seedPosProducts,
  seedPosProductsAndSales,
} from "./seed-pos";

const ORG_NAME = "PT Contoh Sejahtera";
const ORG_SLUG = "contoh-sejahtera";
// WorkOS org id pengganti: resolver auth boundary (src/lib/auth/ids.ts) dan
// integration test memakai ini untuk memetakan session.organizationId ->
// organizations.id. Deterministik supaya seed idempotent.
const ORG_WORKOS_ID = "org_contoh-sejahtera";

/**
 * Seed plants deterministic privileged rows (owner/admin/member + org). Refuse
 * to run against a production environment unless explicitly allowed
 * (bughunt data-tenant). CI/dev/test are unaffected (NODE_ENV unset or
 * development/test there).
 */
export function assertSeedAllowed(
  env: { NODE_ENV?: string; ALLOW_SEED?: string } = process.env,
): void {
  if (env.NODE_ENV === "production" && env.ALLOW_SEED !== "1") {
    throw new Error(
      "Refusing to seed in production. Set ALLOW_SEED=1 to override.",
    );
  }
}

const SEED_USERS = [
  {
    workosUserId: "seed-owner-1",
    email: "owner@contoh.co.id",
    name: "Budi Owner",
    role: "owner" as const,
  },
  {
    workosUserId: "seed-admin-1",
    email: "admin@contoh.co.id",
    name: "Sari Admin",
    role: "admin" as const,
  },
  {
    workosUserId: "seed-member-1",
    email: "member@contoh.co.id",
    name: "Andi Member",
    role: "member" as const,
  },
];

const SEED_BRANCHES = [
  { name: "Kantor Pusat", address: "Jl. Jend. Sudirman No. 1, Jakarta" },
  { name: "Cabang Surabaya", address: "Jl. Basuki Rahmat No. 10, Surabaya" },
];

/**
 * Idempotent + concurrency-safe seed. Everything runs inside one transaction
 * serialized by a session-level advisory lock keyed on the org slug, so two
 * overlapping invocations cannot race the select-then-insert checks.
 * Conflict-safe upserts (onConflictDoNothing) make re-runs and
 * stragglers harmless even after the lock is released.
 */
async function seed() {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('openbizcrm-seed'))`,
    );

    // Org
    let [org] = await tx
      .select()
      .from(organizations)
      .where(eq(organizations.slug, ORG_SLUG))
      .limit(1);
    if (!org) {
      [org] = await tx
        .insert(organizations)
        .values({ name: ORG_NAME, slug: ORG_SLUG, workosOrgId: ORG_WORKOS_ID })
        .onConflictDoNothing()
        .returning();
      if (!org) {
        // Concurrent seed inserted it between lock release risk — re-read.
        [org] = await tx
          .select()
          .from(organizations)
          .where(eq(organizations.slug, ORG_SLUG))
          .limit(1);
      }
      console.log(`+ org ${ORG_SLUG}`);
    }
    // Orgs created before migration 0009 (or by createOrg) have workos_org_id
    // NULL, which makes resolveSessionIds reject the seeded AuthKit session.
    // Backfill the mapping when missing.
    if (!org.workosOrgId) {
      // cubic P2 seed:97 — workos_org_id unik. UPDATE buta bisa abort seluruh
      // seed kalau org lain sudah memegang ORG_WORKOS_ID. Cek pemilik id
      // dulu: bebas → backfill normal; dibawa org lain → pakai sufiks
      // deterministik, jangan mencuri / jangan gagal.
      const [owner] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.workosOrgId, ORG_WORKOS_ID))
        .limit(1);
      const target = owner ? `${ORG_WORKOS_ID}-alt` : ORG_WORKOS_ID;
      await tx
        .update(organizations)
        .set({ workosOrgId: target })
        .where(
          and(
            eq(organizations.slug, ORG_SLUG),
            isNull(organizations.workosOrgId),
          ),
        );
      org.workosOrgId = target;
      console.log(
        owner
          ? `~ workos_org_id bentrok (org lain); ${ORG_SLUG} pakai ${target}`
          : `~ backfilled workos_org_id on org ${ORG_SLUG}`,
      );
    }

    // Branches — org-scoped unique constraint makes this conflict-safe.
    for (const b of SEED_BRANCHES) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      await tx
        .insert(branches)
        .values({ orgId: org.id, ...b })
        .onConflictDoNothing({
          target: [branches.orgId, branches.name],
        });
      console.log(`+ branch ${b.name}`);
    }

    // Users + memberships — workosUserId/email unique make this safe.
    for (const u of SEED_USERS) {
      let [user] = await tx
        .select()
        .from(users)
        .where(eq(users.workosUserId, u.workosUserId))
        .limit(1);
      if (!user) {
        [user] = await tx
          .insert(users)
          .values({
            workosUserId: u.workosUserId,
            email: u.email,
            name: u.name,
            currentOrgId: org.id,
          })
          .onConflictDoNothing()
          .returning();
        if (!user) {
          [user] = await tx
            .select()
            .from(users)
            .where(eq(users.workosUserId, u.workosUserId))
            .limit(1);
        }
        console.log(`+ user ${u.workosUserId}`);
      }
      // Rows created elsewhere before the seed ran (createUser accepts a
      // null currentOrgId) may have it NULL — backfill so session-id
      // resolution works. The column itself has always existed.
      if (!user.currentOrgId) {
        await tx
          .update(users)
          .set({ currentOrgId: org.id })
          .where(eq(users.id, user.id));
        user.currentOrgId = org.id;
      }
      await tx
        .insert(orgMemberships)
        .values({ orgId: org.id, userId: user.id, role: u.role })
        .onConflictDoNothing({
          target: [orgMemberships.orgId, orgMemberships.userId],
        });
      console.log(`+ membership ${u.workosUserId} (${u.role})`);
    }

    // Audit sample
    const logs = await tx
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.orgId, org.id));
    if (logs.length === 0) {
      const [owner] = await tx
        .select()
        .from(users)
        .where(eq(users.workosUserId, "seed-owner-1"))
        .limit(1);
      await tx.insert(auditLogs).values({
        orgId: org.id,
        userId: owner.id,
        action: "seed.sample",
        entity: "organization",
        entityId: org.id,
        metadata: { source: "seed" },
      });
      console.log("+ audit sample");
    }

    // ----- CRM -----
    const [owner] = await tx
      .select()
      .from(users)
      .where(eq(users.workosUserId, "seed-owner-1"))
      .limit(1);
    // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- dua baca di koneksi transaksi seed yang sama: paralel tanpa gain
    const member = await tx
      .select()
      .from(users)
      .where(eq(users.workosUserId, "seed-member-1"))
      .limit(1);

    // 2 companies — unik per (org, name), jadi onConflictDoNothing aman.
    const SEED_COMPANIES = [
      { name: "PT Maju Bersama", industry: "Retail" },
      { name: "CV Tekno Nusantara", industry: "Teknologi" },
    ];
    const companyIds: Record<string, string> = {};
    for (const c of SEED_COMPANIES) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      const [row] = await tx
        .insert(crmCompanies)
        .values({
          orgId: org.id,
          name: c.name,
          industry: c.industry,
          ownerUserId: owner.id,
        })
        .onConflictDoNothing({
          target: [crmCompanies.orgId, crmCompanies.name],
        })
        .returning();
      if (row) {
        companyIds[c.name] = row.id;
        console.log(`+ crm company ${c.name}`);
      }
    }
    // Bila seed sudah pernah jalan, ambil id yang ada.
    const existingCompanies = await tx
      .select()
      .from(crmCompanies)
      .where(eq(crmCompanies.orgId, org.id));
    for (const c of existingCompanies) {
      companyIds[c.name] ??= c.id;
    }

    // 3 contacts
    const SEED_CONTACTS = [
      {
        company: "PT Maju Bersama",
        name: "Rina Sales",
        email: "rina@majubersama.co.id",
        phone: "081234567890",
      },
      {
        company: "PT Maju Bersama",
        name: "Dedi Purchasing",
        email: "dedi@majubersama.co.id",
        phone: "081298765432",
      },
      {
        company: "CV Tekno Nusantara",
        name: "Wawan IT",
        email: "wawan@tekno.id",
        phone: "081311223344",
      },
    ];
    const existingContacts = await tx
      .select()
      .from(crmContacts)
      .where(eq(crmContacts.orgId, org.id));
    const contactByName = new Map(existingContacts.map((c) => [c.name, c]));
    for (const c of SEED_CONTACTS) {
      if (contactByName.has(c.name)) continue;
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      const [row] = await tx
        .insert(crmContacts)
        .values({
          orgId: org.id,
          companyId: companyIds[c.company],
          name: c.name,
          email: c.email,
          phone: c.phone,
        })
        .returning();
      contactByName.set(c.name, row);
      console.log(`+ crm contact ${c.name}`);
    }

    // Pipeline + 6 stages per company PT Maju Bersama (idempotent).
    const mainCompanyId = companyIds["PT Maju Bersama"];
    let [pipeline] = await tx
      .select()
      .from(crmPipelines)
      .where(
        and(
          eq(crmPipelines.orgId, org.id),
          eq(crmPipelines.companyId, mainCompanyId),
          eq(crmPipelines.name, "Pipeline"),
        ),
      )
      .limit(1);
    if (!pipeline) {
      [pipeline] = await tx
        .insert(crmPipelines)
        .values({ orgId: org.id, companyId: mainCompanyId, name: "Pipeline" })
        .onConflictDoNothing()
        .returning();
      if (!pipeline) {
        [pipeline] = await tx
          .select()
          .from(crmPipelines)
          .where(
            and(
              eq(crmPipelines.orgId, org.id),
              eq(crmPipelines.companyId, mainCompanyId),
              eq(crmPipelines.name, "Pipeline"),
            ),
          )
          .limit(1);
      }
      console.log("+ crm pipeline Pipeline");
    }
    const stageRows = await tx
      .select()
      .from(crmStages)
      .where(eq(crmStages.pipelineId, pipeline.id))
      .orderBy(crmStages.position);
    // Guard per nama stage, bukan sekadar "ada beberapa stage": pipeline
    // parsial (mis. tanpa Close Won) membuat stage.name crash saat seeding
    // deal.
    const stageNames = new Set(stageRows.map((s) => s.name));
    const missingStages = DEFAULT_STAGE_NAMES.filter(
      (name) => !stageNames.has(name),
    );
    if (missingStages.length > 0) {
      // Masukkan di urutan kosong SETELAH posisi tertinggi yang sudah ada —
      // posisi kanonik bisa diduduki stage lain pada pipeline parsial, dan
      // onConflictDoNothing akan diam-diam membuang stage itu sehingga
      // stageByName.get(name) crash saat seeding deal. Insert konflik-aman
      // (cubic P2 seed:326): getOrCreateDefaultPipeline konkuren bisa
      // mengisi pipeline kosong setelah read ini; DO NOTHING + re-read
      // supaya seed tidak rollback, bukan insert telanjang yang bisa gagal
      // unik (pipeline, position).
      const nextPos = (stageRows.at(-1)?.position ?? -1) + 1;
      await tx
        .insert(crmStages)
        .values(
          missingStages.map((name, i) => ({
            orgId: org.id,
            pipelineId: pipeline.id,
            name,
            position: nextPos + i,
          })),
        )
        .onConflictDoNothing();
      console.log(`+ crm stages (${missingStages.length} kurang)`);
    }
    const stages = await tx
      .select()
      .from(crmStages)
      .where(eq(crmStages.pipelineId, pipeline.id))
      .orderBy(crmStages.position);
    const stageByName = new Map(stages.map((s) => [s.name, s]));

    // 5 deals spread across stages (idempotent: judul unik dicek dulu).
    const existingDeals = await tx
      .select()
      .from(crmDeals)
      .where(eq(crmDeals.orgId, org.id));
    const dealByTitle = new Map(existingDeals.map((d) => [d.title, d]));
    const SEED_DEALS = [
      {
        title: "Implementasi POS 10 Outlet",
        stage: "Leads Baru",
        value: 120_000_000,
      },
      {
        title: "Langganan Cloud Quarterly",
        stage: "Sudah Dihubungi",
        value: 35_000_000,
      },
      {
        title: "Integrasi ERP Cabang",
        stage: "Dijadwalkan Meeting",
        value: 85_000_000,
      },
      {
        title: "Paket Support Tahunan",
        stage: "Quotation Dikirim",
        value: 45_000_000,
      },
      {
        title: "Upgrade Hardware Server",
        stage: "Close Won",
        value: 60_000_000,
      },
    ];
    const dealIds: string[] = [];
    for (const d of SEED_DEALS) {
      if (dealByTitle.has(d.title)) {
        dealIds.push(dealByTitle.get(d.title)!.id);
        continue;
      }
      const stage = stageByName.get(d.stage)!;
      const closed = stage.name.startsWith("Close");
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      const [row] = await tx
        .insert(crmDeals)
        .values({
          orgId: org.id,
          pipelineId: pipeline.id,
          stageId: stage.id,
          companyId: mainCompanyId,
          contactId: contactByName.get("Rina Sales")!.id,
          title: d.title,
          value: d.value,
          status: stage.name === "Close Won" ? "won" : "open",
          closedAt: closed ? new Date() : null,
        })
        .returning();
      dealIds.push(row.id);
      console.log(`+ crm deal ${d.title} (${d.stage})`);
    }

    // 4 activities pada deal pertama (idempotent: konten dicek dulu).
    const existingActs = await tx
      .select()
      .from(crmActivities)
      .where(eq(crmActivities.orgId, org.id));
    const actContents = new Set(existingActs.map((a) => a.content));
    const SEED_ACTIVITIES = [
      {
        type: "call" as const,
        content: "Telepon perdana, tanya kebutuhan POS",
      },
      {
        type: "meeting" as const,
        content: "Meeting demo produk di kantor klien",
      },
      { type: "task" as const, content: "Kirim proposal harga lengkap" },
      {
        type: "note" as const,
        content: "Klien minta skema pembayaran 3 termin",
      },
    ];
    for (const a of SEED_ACTIVITIES) {
      if (actContents.has(a.content)) continue;
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      await tx.insert(crmActivities).values({
        orgId: org.id,
        dealId: dealIds[0],
        userId: member[0]?.id ?? owner.id,
        type: a.type,
        content: a.content,
      });
      console.log(`+ crm activity [${a.type}]`);
    }

    // ----- Projects / Tasks / Timesheet -----
    const existingProjects = await tx
      .select()
      .from(projects)
      .where(eq(projects.orgId, org.id));
    const projectByCode = new Map(existingProjects.map((p) => [p.code, p]));

    // 2 projects — 1 client-linked.
    const SEED_PROJECTS = [
      {
        code: "PRJ-001",
        name: "Website Company Profile",
        client: "PT Maju Bersama",
        status: "active" as const,
      },
      {
        code: "PRJ-002",
        name: "Portal Internal HRM",
        client: null,
        status: "planning" as const,
      },
    ];
    for (const p of SEED_PROJECTS) {
      if (!projectByCode.has(p.code)) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
        const [row] = await tx
          .insert(projects)
          .values({
            orgId: org.id,
            code: p.code,
            name: p.name,
            clientCompanyId: p.client ? companyIds[p.client] : null,
            status: p.status,
          })
          .returning();
        projectByCode.set(p.code, row);
        console.log(`+ project ${p.code} ${p.name}`);
      }
    }

    // 10 tasks across statuses (idempotent: judul dicek per proyek — judul
    // sama di proyek lain tidak boleh men-skip seed PRJ-001; unique
    // (org,project,title,dueDate) hanya berlaku saat dueDate terisi).
    const existingTasks = await tx
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.orgId, org.id),
          eq(tasks.projectId, projectByCode.get("PRJ-001")!.id),
        ),
      );
    const mainProject = projectByCode.get("PRJ-001")!;
    const taskTitles = new Set(existingTasks.map((t) => t.title));
    const SEED_TASKS: {
      title: string;
      status: "todo" | "in_progress" | "review" | "done" | "blocked";
      priority: "low" | "medium" | "high" | "urgent";
      assignee: "owner" | "member";
    }[] = [
      {
        title: "Setup repo & CI",
        status: "done",
        priority: "high",
        assignee: "owner",
      },
      {
        title: "Desain landing page",
        status: "done",
        priority: "medium",
        assignee: "member",
      },
      {
        title: "Halaman Beranda",
        status: "in_progress",
        priority: "high",
        assignee: "member",
      },
      {
        title: "Halaman Tentang Kami",
        status: "in_progress",
        priority: "medium",
        assignee: "member",
      },
      {
        title: "Halaman Layanan",
        status: "todo",
        priority: "medium",
        assignee: "member",
      },
      {
        title: "Form Kontak",
        status: "todo",
        priority: "low",
        assignee: "owner",
      },
      {
        title: "Review SEO & meta tags",
        status: "review",
        priority: "medium",
        assignee: "owner",
      },
      {
        title: "Deploy ke production",
        status: "todo",
        priority: "urgent",
        assignee: "owner",
      },
      {
        title: "Integrasi analytics",
        status: "blocked",
        priority: "low",
        assignee: "member",
      },
      {
        title: "Riset kompetitor",
        status: "todo",
        priority: "low",
        assignee: "member",
      },
    ];
    const createdTasks: (typeof tasks.$inferSelect)[] = [...existingTasks];
    let position = 0;
    for (const t of SEED_TASKS) {
      if (taskTitles.has(t.title)) continue;
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed; position++ bergantung pada hasil sisipan sebelumnya
      const [row] = await tx
        .insert(tasks)
        .values({
          orgId: org.id,
          projectId: mainProject.id,
          title: t.title,
          status: t.status,
          priority: t.priority,
          assigneeId: (t.assignee === "owner" ? owner : member[0])?.id ?? null,
          position: position++,
        })
        .returning();
      createdTasks.push(row);
      console.log(`+ task ${t.title} (${t.status})`);
    }

    // 1 daily standup template.
    const [tpl] = await tx
      .select()
      .from(taskTemplates)
      .where(
        and(
          eq(taskTemplates.orgId, org.id),
          eq(taskTemplates.name, "Daily Standup"),
        ),
      )
      .limit(1);
    if (!tpl) {
      await tx.insert(taskTemplates).values({
        orgId: org.id,
        name: "Daily Standup",
        description: "Ritual harian: progress, blocker, rencana hari ini.",
        priority: "medium",
      });
      console.log("+ task template Daily Standup");
    }

    // A few timesheet rows (closed timers).
    const existingTs = await tx
      .select()
      .from(timesheets)
      .where(eq(timesheets.orgId, org.id));
    if (existingTs.length === 0 && createdTasks.length >= 2) {
      const memberUser = member[0] ?? owner;
      const now = Date.now();
      const rows = [
        { task: createdTasks[0], minutes: 95, offsetMin: 600 },
        { task: createdTasks[1], minutes: 40, offsetMin: 300 },
        { task: createdTasks[2], minutes: 65, offsetMin: 120 },
      ];
      for (const r of rows) {
        const startedAt = new Date(now - r.offsetMin * 60_000);
        const endedAt = new Date(startedAt.getTime() + r.minutes * 60_000);
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
        await tx.insert(timesheets).values({
          orgId: org.id,
          taskId: r.task.id,
          userId: memberUser.id,
          startedAt,
          endedAt,
          minutes: r.minutes,
          notes: "Seed timesheet",
        });
      }
      console.log("+ timesheet rows (3)");
    }

    // ----- LMS + Pengumuman + Review 360 (idempoten) -----

    // 1 kursus + 1 materi + 1 completion.
    let [seedCourse] = await tx
      .select()
      .from(courses)
      .where(
        and(
          eq(courses.orgId, org.id),
          eq(courses.title, "Onboarding Karyawan"),
        ),
      )
      .limit(1);
    if (!seedCourse) {
      [seedCourse] = await tx
        .insert(courses)
        .values({
          orgId: org.id,
          title: "Onboarding Karyawan",
          description: "Kursus wajib karyawan baru.",
          createdBy: owner.id,
        })
        .onConflictDoNothing({ target: [courses.orgId, courses.title] })
        .returning();
      console.log("+ course Onboarding Karyawan");
    }
    if (seedCourse) {
      const [mat] = await tx
        .select()
        .from(courseMaterials)
        .where(eq(courseMaterials.courseId, seedCourse.id))
        .limit(1);
      if (!mat) {
        await tx.insert(courseMaterials).values({
          orgId: org.id,
          courseId: seedCourse.id,
          title: "Modul 1: Budaya Kerja",
          content: "Selamat datang! Modul ini membahas nilai dan ritme kerja.",
        });
        console.log("+ course material Modul 1");
      }
      const done = await tx
        .select()
        .from(courseCompletions)
        .where(
          and(
            eq(courseCompletions.courseId, seedCourse.id),
            eq(courseCompletions.userId, member[0]?.id ?? owner.id),
          ),
        )
        .limit(1);
      if (done.length === 0) {
        await tx.insert(courseCompletions).values({
          orgId: org.id,
          courseId: seedCourse.id,
          userId: member[0]?.id ?? owner.id,
        });
        console.log("+ course completion (member)");
      }
    }

    // 1 pengumuman.
    const [ann] = await tx
      .select()
      .from(announcements)
      .where(eq(announcements.orgId, org.id))
      .limit(1);
    if (!ann) {
      await tx.insert(announcements).values({
        orgId: org.id,
        title: "Selamat Datang di OpenBizCRM",
        body: "Portal internal: HRM, CRM, keuangan, dan penilaian 360 dalam satu tempat.",
        createdBy: owner.id,
      });
      console.log("+ announcement");
    }

    // Review 360: 1 form aktif + periode + assignment + respons.
    let [rform] = await tx
      .select()
      .from(reviewForms)
      .where(
        and(
          eq(reviewForms.orgId, org.id),
          eq(reviewForms.title, "Review Kinerja 360"),
        ),
      )
      .limit(1);
    if (!rform) {
      [rform] = await tx
        .insert(reviewForms)
        .values({
          orgId: org.id,
          title: "Review Kinerja 360",
          description:
            "Penilaian dua arah: atasan, rekan, bawahan, diri sendiri.",
          status: "active",
          slug: `review-kinerja-360-${org.id.slice(0, 8)}`,
          fields: [
            {
              key: "skor",
              label: "Skor keseluruhan (1-5)",
              type: "number",
              required: true,
              min: 1,
              max: 5,
            },
            {
              key: "kekuatan",
              label: "Kekuatan",
              type: "textarea",
              required: true,
            },
            {
              key: "perbaikan",
              label: "Area perbaikan",
              type: "textarea",
              required: false,
            },
          ],
          createdBy: owner.id,
        })
        .onConflictDoNothing({ target: reviewForms.slug })
        .returning();
      console.log("+ review form Review Kinerja 360 (aktif)");
    }
    if (rform) {
      let [period] = await tx
        .select()
        .from(reviewPeriods)
        .where(
          and(
            eq(reviewPeriods.orgId, org.id),
            eq(reviewPeriods.formId, rform.id),
          ),
        )
        .limit(1);
      if (!period) {
        [period] = await tx
          .insert(reviewPeriods)
          .values({
            orgId: org.id,
            formId: rform.id,
            title: "Review Kinerja Q4",
            status: "open",
            createdBy: owner.id,
          })
          .returning();
        console.log("+ review period Q4 (open)");
      }
      // 2 assignment: member self-review + owner menilai member.
      const pairRows = [
        {
          revieweeUserId: member[0]?.id ?? owner.id,
          reviewerUserId: member[0]?.id ?? owner.id,
          relation: "self" as const,
        },
        {
          revieweeUserId: member[0]?.id ?? owner.id,
          reviewerUserId: owner.id,
          relation: "supervisor" as const,
        },
      ];
      await tx
        .insert(reviewAssignments)
        .values(
          pairRows.map((p) => ({
            orgId: org.id,
            periodId: period!.id,
            reviewerUserId: p.reviewerUserId,
            revieweeUserId: p.revieweeUserId,
            relation: p.relation,
          })),
        )
        .onConflictDoNothing({
          target: [
            reviewAssignments.periodId,
            reviewAssignments.reviewerUserId,
            reviewAssignments.revieweeUserId,
          ],
        });
      console.log("+ review assignments (2)");

      // 1 respons terisi (self review member), kalau belum ada.
      const seededSelf = member[0]?.id ?? owner.id;
      const selfAssignment = await tx
        .select()
        .from(reviewAssignments)
        .where(
          and(
            eq(reviewAssignments.periodId, period!.id),
            eq(reviewAssignments.reviewerUserId, seededSelf),
            // Filter reviewee + relation (cubic seed.ts:844): tanpa itu
            // assignment milik reviewee lain bisa menerima jawaban self.
            eq(reviewAssignments.revieweeUserId, seededSelf),
            eq(reviewAssignments.relation, "self"),
          ),
        )
        .limit(1);
      if (selfAssignment[0] && selfAssignment[0].status === "pending") {
        const existing = await tx
          .select()
          .from(reviewResponses)
          .where(eq(reviewResponses.assignmentId, selfAssignment[0].id))
          .limit(1);
        if (existing.length === 0) {
          await tx.insert(reviewResponses).values({
            orgId: org.id,
            assignmentId: selfAssignment[0].id,
            answers: {
              skor: 4,
              kekuatan: "Konsisten menyelesaikan task tepat waktu.",
              perbaikan: "Komunikasi lintas tim bisa lebih proaktif.",
            },
            submittedByUserId: member[0]?.id ?? owner.id,
          });
          await tx
            .update(reviewAssignments)
            .set({ status: "submitted" })
            .where(eq(reviewAssignments.id, selfAssignment[0].id));
          console.log("+ review response (self, submitted)");
        }
      }
    }

    // ----- HRM penuh: departments, positions, employees, presensi, cuti, payroll -----
    const DAY_MS = 86_400_000;
    const seedNow = Date.now();
    // Hari kalender UTC "YYYY-MM-DD" untuk kolom date.
    const dayISO = (ms: number) => new Date(ms).toISOString().slice(0, 10);

    const branchRows = await tx
      .select()
      .from(branches)
      .where(eq(branches.orgId, org.id));
    const mainBranch =
      branchRows.find((b) => b.name === "Kantor Pusat") ?? branchRows[0];

    // Departments + positions: tanpa unique DB, guard by name dalam lock.
    const existingDepts = await tx
      .select()
      .from(departments)
      .where(eq(departments.orgId, org.id));
    const deptByName = new Map(existingDepts.map((d) => [d.name, d]));
    for (const name of ["Operasional", "Keuangan"]) {
      if (deptByName.has(name)) continue;
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      const [row] = await tx
        .insert(departments)
        .values({ orgId: org.id, name })
        .returning();
      deptByName.set(name, row);
      console.log(`+ department ${name}`);
    }
    const existingPositions = await tx
      .select()
      .from(positions)
      .where(eq(positions.orgId, org.id));
    const positionByName = new Map(existingPositions.map((p) => [p.name, p]));
    for (const name of ["Staff", "Supervisor"]) {
      if (positionByName.has(name)) continue;
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      const [row] = await tx
        .insert(positions)
        .values({ orgId: org.id, name })
        .returning();
      positionByName.set(name, row);
      console.log(`+ position ${name}`);
    }

    // 3 karyawan: gaji pokok IDR plausibel + status pajak PPh 21. EMP-001
    // ditaut ke user member (satu user = satu karyawan per org). phone +
    // waNotifyOptIn (issue #21): EMP-003 tidak opt-in, jadi tidak dinotifikasi.
    const SEED_EMPLOYEES = [
      {
        employeeNo: "EMP-001",
        name: "Andi Member",
        linkMember: true,
        department: "Operasional",
        position: "Staff",
        taxStatus: "TK0" as const,
        baseSalary: 7_500_000,
        bankName: "BCA",
        bankAccount: "1234567890",
        phone: "081234567801",
        waNotifyOptIn: true,
        hireDate: "2024-01-15",
      },
      {
        employeeNo: "EMP-002",
        name: "Dewi Lestari",
        linkMember: false,
        department: "Operasional",
        position: "Staff",
        taxStatus: "TK0" as const,
        baseSalary: 6_500_000,
        bankName: "Mandiri",
        bankAccount: "8901234567",
        phone: "081234567802",
        waNotifyOptIn: true,
        hireDate: "2024-03-01",
      },
      {
        employeeNo: "EMP-003",
        name: "Rudi Hartono",
        linkMember: false,
        department: "Keuangan",
        position: "Supervisor",
        taxStatus: "KI1" as const,
        baseSalary: 12_000_000,
        bankName: "BRI",
        bankAccount: "001234567890",
        phone: "081234567803",
        waNotifyOptIn: false,
        hireDate: "2023-06-01",
      },
    ];
    // Guard JS by employeeNo: DB lama belum punya employees_org_no_unique
    // (migrasi 0029) sehingga ON CONFLICT bertarget abort; guard dalam
    // advisory lock + DO NOTHING telanjang sebagai backstop.
    const preEmployees = await tx
      .select()
      .from(employees)
      .where(eq(employees.orgId, org.id));
    const preEmployeeNos = new Set(preEmployees.map((e) => e.employeeNo));
    for (const e of SEED_EMPLOYEES) {
      if (preEmployeeNos.has(e.employeeNo)) continue;
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      await tx
        .insert(employees)
        .values({
          orgId: org.id,
          branchId: mainBranch.id,
          userId: e.linkMember ? (member[0]?.id ?? null) : null,
          departmentId: deptByName.get(e.department)!.id,
          positionId: positionByName.get(e.position)!.id,
          employeeNo: e.employeeNo,
          name: e.name,
          taxStatus: e.taxStatus,
          baseSalary: e.baseSalary,
          bankName: e.bankName,
          bankAccount: e.bankAccount,
          phone: e.phone,
          waNotifyOptIn: e.waNotifyOptIn,
          hireDate: e.hireDate,
        })
        .onConflictDoNothing();
      preEmployeeNos.add(e.employeeNo);
      console.log(`+ employee ${e.employeeNo} ${e.name}`);
    }
    // Backfill baris demo pra-0035 (phone NULL): hanya yang nomornya masih
    // kosong — nomor yang sudah diisi admin tidak pernah ditimpa.
    for (const e of SEED_EMPLOYEES) {
      // react-doctor-disable-next-line react-doctor/js-index-maps -- daftar pra-seed hanya beberapa baris; find menjaga kecocokan pertama bila DB lama punya nomor ganda
      const existing = preEmployees.find(
        (row) => row.employeeNo === e.employeeNo,
      );
      if (!existing || existing.phone !== null) continue;
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      await tx
        .update(employees)
        .set({ phone: e.phone, waNotifyOptIn: e.waNotifyOptIn })
        .where(and(eq(employees.id, existing.id), isNull(employees.phone)));
      console.log(
        `~ employee ${e.employeeNo} backfilled phone + wa_notify_opt_in`,
      );
    }
    const employeeRows = await tx
      .select()
      .from(employees)
      .where(eq(employees.orgId, org.id));
    const employeeByNo = new Map(employeeRows.map((e) => [e.employeeNo, e]));

    // Presensi: idempoten lintas hari UTC — bila seed presensi sudah ada,
    // jangan menyisipkan duplikat bergeser tanggal (M13).
    const existingSeedAttendance = await tx
      .select({ id: attendances.id })
      .from(attendances)
      .where(
        and(
          eq(attendances.orgId, org.id),
          eq(attendances.notes, "Seed presensi"),
        ),
      )
      .limit(1);
    if (existingSeedAttendance.length === 0) {
      const SEED_ATTENDANCE = [
        {
          no: "EMP-001",
          dayOffset: 1,
          status: "ontime" as const,
          method: "gps" as const,
          overtimeMinutes: 0,
        },
        {
          no: "EMP-001",
          dayOffset: 2,
          status: "ontime" as const,
          method: "wifi" as const,
          overtimeMinutes: 0,
        },
        {
          no: "EMP-002",
          dayOffset: 1,
          status: "late" as const,
          method: "gps" as const,
          overtimeMinutes: 60,
        },
      ];
      for (const a of SEED_ATTENDANCE) {
        const day = dayISO(seedNow - a.dayOffset * DAY_MS);
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
        await tx
          .insert(attendances)
          .values({
            orgId: org.id,
            employeeId: employeeByNo.get(a.no)!.id,
            date: day,
            checkInAt: new Date(
              `${day}T${a.status === "late" ? "02:15:00" : "01:00:00"}Z`,
            ),
            checkOutAt: new Date(`${day}T10:00:00Z`),
            method: a.method,
            status: a.status,
            overtimeMinutes: a.overtimeMinutes,
            notes: "Seed presensi",
          })
          .onConflictDoNothing({
            target: [attendances.employeeId, attendances.date],
          });
        console.log(`+ attendance ${a.no} ${day} (${a.status})`);
      }
    }

    // Saldo cuti tahun berjalan + 1 pengajuan cuti.
    const seedYear = new Date(seedNow).getUTCFullYear();
    for (const e of employeeRows) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      await tx
        .insert(leaveBalances)
        .values({
          orgId: org.id,
          employeeId: e.id,
          year: seedYear,
          cutiRemaining: 12,
          izinRemaining: 12,
        })
        .onConflictDoNothing({
          target: [leaveBalances.employeeId, leaveBalances.year],
        });
    }
    console.log(`+ leave balances ${seedYear} (${employeeRows.length})`);
    const leaveStart = dayISO(seedNow + 7 * DAY_MS);
    const leaveEnd = dayISO(seedNow + 9 * DAY_MS);
    const SEED_LEAVE_REASON = "Libur keluarga ke Yogyakarta";
    const emp2 = employeeByNo.get("EMP-002")!;
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`leave:${org.id}:${emp2.id}`}))`,
    );
    const existingLeave = await tx
      .select()
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.orgId, org.id),
          eq(leaveRequests.employeeId, emp2.id),
        ),
      );
    const hasSeedOrOverlap = existingLeave.some(
      (r) =>
        r.reason === SEED_LEAVE_REASON ||
        (r.isActive && r.startDate <= leaveEnd && r.endDate >= leaveStart),
    );
    if (!hasSeedOrOverlap) {
      await tx.insert(leaveRequests).values({
        orgId: org.id,
        employeeId: emp2.id,
        type: "cuti",
        startDate: leaveStart,
        endDate: leaveEnd,
        reason: SEED_LEAVE_REASON,
        isActive: true,
      });
      console.log(`+ leave request cuti ${leaveStart}..${leaveEnd}`);
    }

    // Payroll: 1 run draft periode berjalan + slip per karyawan. Breakdown
    // dihitung engine asli (TER PPh 21 + BPJS) supaya konsisten dengan app.
    const seedMonth = new Date(seedNow).getUTCMonth() + 1;
    let [payrun] = await tx
      .select()
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.orgId, org.id),
          eq(payrollRuns.year, seedYear),
          eq(payrollRuns.month, seedMonth),
        ),
      )
      .limit(1);
    if (!payrun) {
      [payrun] = await tx
        .insert(payrollRuns)
        .values({
          orgId: org.id,
          year: seedYear,
          month: seedMonth,
          status: "draft",
          createdBy: owner.id,
        })
        .onConflictDoNothing()
        .returning();
      if (!payrun) {
        [payrun] = await tx
          .select()
          .from(payrollRuns)
          .where(
            and(
              eq(payrollRuns.orgId, org.id),
              eq(payrollRuns.year, seedYear),
              eq(payrollRuns.month, seedMonth),
            ),
          )
          .limit(1);
      }
      console.log(`+ payroll run ${seedYear}-${seedMonth} (draft)`);
    }
    if (payrun) {
      for (const e of employeeRows) {
        const breakdown = computePayslip({
          employeeId: e.id,
          name: e.name,
          taxStatus: e.taxStatus,
          baseSalary: e.baseSalary,
          unpaidLeaveDays: 0,
          weekdayOvertimeHours: e.employeeNo === "EMP-002" ? 2 : 0,
          restdayOvertimeHours: 0,
          monthsWorked: 12,
          includeThr: false,
        });
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
        await tx
          .insert(payslips)
          .values({
            orgId: org.id,
            runId: payrun.id,
            employeeId: e.id,
            breakdown,
            netAmount: breakdown.net,
          })
          .onConflictDoNothing({
            target: [payslips.runId, payslips.employeeId],
          });
      }
      console.log(`+ payslips (${employeeRows.length})`);
    }

    // ----- Finance minimal: CoA + jurnal balanced + invoice -----
    // Kode akun = kode kanonik yang dipakai service (invoicing/accounting):
    // invoice draft seed tetap bisa dikirim (send) lewat app.
    const SEED_COA = [
      { code: "1-1000", name: "Kas", type: "asset" as const },
      { code: "1-1100", name: "Bank BCA", type: "asset" as const },
      { code: "1-1300", name: "Piutang Usaha", type: "asset" as const },
      { code: "2-2000", name: "PPN Keluaran", type: "liability" as const },
      { code: "3-1000", name: "Modal", type: "equity" as const },
      { code: "4-1000", name: "Pendapatan Jasa", type: "revenue" as const },
      { code: "5-1000", name: "Beban Gaji", type: "expense" as const },
      { code: "5-2000", name: "Beban Operasional", type: "expense" as const },
    ];
    for (const a of SEED_COA) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      await tx
        .insert(accounts)
        .values({ orgId: org.id, ...a })
        .onConflictDoNothing({
          target: [accounts.orgId, accounts.code],
        });
      console.log(`+ account ${a.code} ${a.name}`);
    }
    const accountRows = await tx
      .select()
      .from(accounts)
      .where(eq(accounts.orgId, org.id));
    const accountByCode = new Map(accountRows.map((a) => [a.code, a]));

    // Jurnal kas #1, balanced: Dr Kas 5jt / Cr Pendapatan Jasa 5jt.
    let [entry] = await tx
      .select()
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.orgId, org.id),
          eq(journalEntries.entryNumber, 1),
        ),
      )
      .limit(1);
    if (!entry) {
      [entry] = await tx
        .insert(journalEntries)
        .values({
          orgId: org.id,
          entryNumber: 1,
          date: dayISO(seedNow),
          description: "Penerimaan kas jasa konsultasi",
          status: "posted",
          source: "manual",
          paymentMethod: "cash",
          createdBy: owner.id,
          postedAt: new Date(seedNow),
        })
        .onConflictDoNothing()
        .returning();
      if (!entry) {
        [entry] = await tx
          .select()
          .from(journalEntries)
          .where(
            and(
              eq(journalEntries.orgId, org.id),
              eq(journalEntries.entryNumber, 1),
            ),
          )
          .limit(1);
      }
      console.log("+ journal entry #1 (posted, balanced)");
    }
    if (entry) {
      const entryLines = await tx
        .select()
        .from(journalLines)
        .where(eq(journalLines.entryId, entry.id))
        .limit(1);
      if (entryLines.length === 0) {
        await tx.insert(journalLines).values([
          {
            orgId: org.id,
            entryId: entry.id,
            accountId: accountByCode.get("1-1000")!.id,
            debit: 5_000_000,
            credit: 0,
            description: "Kas masuk",
          },
          {
            orgId: org.id,
            entryId: entry.id,
            accountId: accountByCode.get("4-1000")!.id,
            debit: 0,
            credit: 5_000_000,
            description: "Pendapatan jasa",
          },
        ]);
        console.log("+ journal lines #1 (Dr 5jt = Cr 5jt)");
      }
    }

    // Invoice draft (konsisten app: draft belum punya jurnal; PPN 11% pas:
    // 10jt + 1,1jt = 11,1jt).
    let [invoice] = await tx
      .select()
      .from(invoices)
      .where(
        and(eq(invoices.orgId, org.id), eq(invoices.invoiceNumber, "INV-001")),
      )
      .limit(1);
    if (!invoice) {
      [invoice] = await tx
        .insert(invoices)
        .values({
          orgId: org.id,
          invoiceNumber: "INV-001",
          companyId: mainCompanyId,
          contactId: contactByName.get("Rina Sales")!.id,
          status: "draft",
          issueDate: dayISO(seedNow),
          dueDate: dayISO(seedNow + 30 * DAY_MS),
          taxPct: 11,
          subtotal: 10_000_000,
          taxAmount: 1_100_000,
          total: 11_100_000,
          notes: "Jasa implementasi POS tahap 1",
          createdBy: owner.id,
        })
        .onConflictDoNothing()
        .returning();
      if (!invoice) {
        [invoice] = await tx
          .select()
          .from(invoices)
          .where(
            and(
              eq(invoices.orgId, org.id),
              eq(invoices.invoiceNumber, "INV-001"),
            ),
          )
          .limit(1);
      }
      console.log("+ invoice INV-001 (draft, Rp11,1jt)");
    }
    if (invoice) {
      const invItems = await tx
        .select()
        .from(invoiceItems)
        .where(eq(invoiceItems.invoiceId, invoice.id))
        .limit(1);
      if (invItems.length === 0) {
        await tx.insert(invoiceItems).values([
          {
            orgId: org.id,
            invoiceId: invoice.id,
            description: "Jasa implementasi POS tahap 1",
            qty: 1,
            unitPrice: 10_000_000,
            lineTotal: 10_000_000,
          },
        ]);
        console.log("+ invoice item INV-001");
      }
    }

    // ----- Finance lanjutan: aset tetap + depresiasi, anggaran, beban -----
    await seedFinanceAssetsAndBudgets(tx, {
      orgId: org.id,
      ownerId: owner.id,
      seedNow,
    });

    // ----- POS: produk + penjualan + mutasi stok + jurnal -----
    await seedPosProductsAndSales(tx, {
      orgId: org.id,
      ownerId: owner.id,
      seedNow,
    });

    // ----- Collaboration minimal: chat + drive -----
    const [admin] = await tx
      .select()
      .from(users)
      .where(eq(users.workosUserId, "seed-admin-1"))
      .limit(1);
    // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- dua baca di koneksi transaksi seed yang sama: paralel tanpa gain
    let [convo] = await tx
      .select()
      .from(chatConversations)
      .where(
        and(
          eq(chatConversations.orgId, org.id),
          eq(chatConversations.name, "Umum"),
        ),
      )
      .limit(1);
    if (!convo) {
      [convo] = await tx
        .insert(chatConversations)
        .values({
          orgId: org.id,
          kind: "group",
          name: "Umum",
          createdBy: owner.id,
        })
        .returning();
      console.log("+ chat conversation Umum");
    }
    if (convo) {
      for (const u of [owner, admin, member[0] ?? owner]) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
        await tx
          .insert(chatConversationMembers)
          .values({
            conversationId: convo.id,
            orgId: org.id,
            userId: u.id,
          })
          .onConflictDoNothing({
            target: [
              chatConversationMembers.conversationId,
              chatConversationMembers.userId,
            ],
          });
      }
      console.log("+ chat members (3)");
      // Guard by body (pola crm activities): client_msg_id tidak ditulis
      // karena DB lama belum punya kolomnya; NULL = pengirim lama (sah
      // per skema) dan guard isi tetap idempoten di semua state migrasi.
      const SEED_CHAT = [
        {
          user: owner,
          body: "Selamat datang di channel Umum! Gunakan ruang ini untuk koordinasi harian.",
        },
        {
          user: member[0] ?? owner,
          body: "Siap! Update PRJ-001: halaman Beranda sudah 80%.",
        },
        {
          user: admin,
          body: "Jangan lupa isi presensi sebelum jam 9 ya.",
        },
      ];
      const existingMsgs = await tx
        .select({ body: chatMessages.body })
        .from(chatMessages)
        .where(eq(chatMessages.conversationId, convo.id));
      const existingBodies = new Set(existingMsgs.map((m) => m.body));
      for (const m of SEED_CHAT) {
        if (existingBodies.has(m.body)) continue;
        // SQL mentah kolom eksplisit: builder Drizzle selalu menyertakan
        // client_msg_id (tak ada di DB lama) walau tak diisi. Kolom yang
        // disebut ada di semua state migrasi; client_msg_id NULL = sah.
        await tx.execute(sql`
          INSERT INTO chat_messages (conversation_id, org_id, user_id, body)
          VALUES (${convo.id}, ${org.id}, ${m.user.id}, ${m.body})
          ON CONFLICT DO NOTHING
        `);
        existingBodies.add(m.body);
      }
      console.log("+ chat messages (3)");
    }

    let [driveFolder] = await tx
      .select()
      .from(driveFolders)
      .where(
        and(
          eq(driveFolders.orgId, org.id),
          isNull(driveFolders.parentId),
          eq(driveFolders.name, "Dokumen Umum"),
        ),
      )
      .limit(1);
    if (!driveFolder) {
      [driveFolder] = await tx
        .insert(driveFolders)
        .values({
          orgId: org.id,
          parentId: null,
          name: "Dokumen Umum",
          createdBy: owner.id,
        })
        .returning();
      console.log("+ drive folder Dokumen Umum");
    }
    if (driveFolder) {
      // key unik global → namespaced org.
      const fileKey = `seed/${org.id}/sop-kerja.txt`;
      const [existingFile] = await tx
        .select()
        .from(driveFiles)
        .where(eq(driveFiles.key, fileKey))
        .limit(1);
      if (!existingFile) {
        await tx
          .insert(driveFiles)
          .values({
            orgId: org.id,
            folderId: driveFolder.id,
            key: fileKey,
            fileName: "SOP Kerja.txt",
            mimeType: "text/plain",
            sizeBytes: 128,
            uploadedBy: owner.id,
            status: "confirmed",
            confirmedAt: new Date(seedNow),
          })
          .onConflictDoNothing({ target: driveFiles.key });
        console.log("+ drive file SOP Kerja.txt");
      }
    }

    // ----- Organisasi kedua (multi-org showcase): CV Nusantara Digital -----
    const ORG2_NAME = "CV Nusantara Digital";
    const ORG2_SLUG = "nusantara-digital";
    const ORG2_WORKOS_ID = "org_nusantara-digital";

    let [org2] = await tx
      .select()
      .from(organizations)
      .where(
        or(
          eq(organizations.slug, ORG2_SLUG),
          eq(organizations.workosOrgId, ORG2_WORKOS_ID),
        ),
      )
      .limit(1);
    if (!org2) {
      [org2] = await tx
        .insert(organizations)
        .values({
          name: ORG2_NAME,
          slug: ORG2_SLUG,
          workosOrgId: ORG2_WORKOS_ID,
        })
        .onConflictDoNothing()
        .returning();
      if (!org2) {
        [org2] = await tx
          .select()
          .from(organizations)
          .where(
            or(
              eq(organizations.slug, ORG2_SLUG),
              eq(organizations.workosOrgId, ORG2_WORKOS_ID),
            ),
          )
          .limit(1);
      }
      console.log(`+ org ${ORG2_SLUG}`);
    } else if (!org2.workosOrgId) {
      const [taken] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.workosOrgId, ORG2_WORKOS_ID))
        .limit(1);
      if (!taken) {
        await tx
          .update(organizations)
          .set({ workosOrgId: ORG2_WORKOS_ID })
          .where(eq(organizations.id, org2.id));
      }
    }

    await tx
      .insert(branches)
      .values({
        orgId: org2.id,
        name: "Kantor Bandung",
        address: "Jl. Asia Afrika No. 45, Bandung",
      })
      .onConflictDoNothing({ target: [branches.orgId, branches.name] });
    const [org2Branch] = await tx
      .select()
      .from(branches)
      .where(
        and(eq(branches.orgId, org2.id), eq(branches.name, "Kantor Bandung")),
      )
      .limit(1);

    await tx
      .insert(orgMemberships)
      .values([
        { orgId: org2.id, userId: owner.id, role: "owner" },
        { orgId: org2.id, userId: admin.id, role: "admin" },
      ])
      .onConflictDoNothing({
        target: [orgMemberships.orgId, orgMemberships.userId],
      });
    // Backfill owner pada DB showcase lama yang sebelumnya punya 0 owner di org2 (M11).
    const existingOrg2Owners = await tx
      .select({ id: orgMemberships.id })
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, org2.id),
          eq(orgMemberships.role, "owner"),
          isNull(orgMemberships.revokedAt),
        ),
      )
      .limit(1);
    if (existingOrg2Owners.length === 0) {
      await tx
        .update(orgMemberships)
        .set({ role: "owner", revokedAt: null })
        .where(
          and(
            eq(orgMemberships.orgId, org2.id),
            eq(orgMemberships.userId, owner.id),
          ),
        );
    }
    console.log("+ org2 memberships (owner=owner, admin=admin)");

    for (const a of SEED_COA) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
      await tx
        .insert(accounts)
        .values({ orgId: org2.id, ...a })
        .onConflictDoNothing({
          target: [accounts.orgId, accounts.code],
        });
    }

    let [org2Dept] = await tx
      .select()
      .from(departments)
      .where(
        and(
          eq(departments.orgId, org2.id),
          eq(departments.name, "Produk Digital"),
        ),
      )
      .limit(1);
    if (!org2Dept) {
      [org2Dept] = await tx
        .insert(departments)
        .values({ orgId: org2.id, name: "Produk Digital" })
        .returning();
    }

    let [org2Pos] = await tx
      .select()
      .from(positions)
      .where(and(eq(positions.orgId, org2.id), eq(positions.name, "Engineer")))
      .limit(1);
    if (!org2Pos) {
      [org2Pos] = await tx
        .insert(positions)
        .values({ orgId: org2.id, name: "Engineer" })
        .returning();
    }

    const [existingOrg2Emp] = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(
        and(eq(employees.orgId, org2.id), eq(employees.employeeNo, "ND-001")),
      )
      .limit(1);
    if (!existingOrg2Emp) {
      await tx
        .insert(employees)
        .values({
          orgId: org2.id,
          branchId: org2Branch.id,
          userId: admin.id,
          departmentId: org2Dept.id,
          positionId: org2Pos.id,
          employeeNo: "ND-001",
          name: "Sari Admin",
          taxStatus: "TK0",
          baseSalary: 9_500_000,
          bankName: "BCA",
          bankAccount: "9988776655",
          phone: "081234567899",
          waNotifyOptIn: true,
          hireDate: "2024-06-01",
        })
        .onConflictDoNothing();
      console.log("+ org2 employee ND-001 Sari Admin");
    }

    await seedPosProducts(tx, org2.id, buildSeedOrg2PosProducts());
  });

  console.log("Seed selesai (idempotent).");
}

// Only auto-run when invoked directly (`bun src/db/seed.ts`); importing
// this module (e.g. unit tests for assertSeedAllowed) must not seed.
const invokedDirectly =
  typeof process.argv[1] === "string" &&
  /(^|[\\/])seed\.(ts|js|cjs|mjs)$/.test(process.argv[1]);
if (invokedDirectly) {
  assertSeedAllowed();
  seed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
