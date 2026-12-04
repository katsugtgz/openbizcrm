import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { and, eq, inArray } from "drizzle-orm";
import { employees, organizations, users, whatsappOutbox } from "@/db/schema";
import {
  buildMeetingRecapPdf,
  sanitizePdfText,
  wrapPdfLines,
} from "@/lib/ai/pdf";
import { resolveJitsiClientConfig, resolveJitsiConfig } from "@/lib/chat/jitsi";
import { JitsiMeetingPanel } from "@/components/chat/jitsi-meeting-panel";
import { renderQrSvg } from "@/lib/whatsapp/qr-svg";
import {
  advanceCandidateStage,
  canAdvanceCandidate,
  onboardCandidate,
  addCandidate,
  createJobPosting,
} from "@/lib/hrm/recruitment-service";
import {
  computeMonthlyInstallment,
  getSavingsSummary,
  recordSaving,
  requestLoan,
  actLoanApproval,
} from "@/lib/hrm/savings-loans-service";
import {
  actReimbursementApproval,
  markReimbursementPaid,
  submitReimbursement,
} from "@/lib/hrm/reimbursement-service";
import { computePayslip } from "@/lib/payroll/engine";
import { ValidationError } from "@/lib/safe-redirect-error";

const itDb = process.env.RUN_DB_TESTS === "1" ? it : it.skip;

describe("Gate 2 Challenger: PDF Generator (src/lib/ai/pdf.ts)", () => {
  it("sanitizes Indonesian/Unicode punctuation, parentheses, and backslashes cleanly", () => {
    const raw =
      "Evaluasi Q4 — target ‘utama’ & “prioritas” – revisi (test)\\folder\\file • selesai…\u00A0🎉 café";
    const clean = sanitizePdfText(raw);
    expect(clean).toBe(
      "Evaluasi Q4 -- target 'utama' & \"prioritas\" - revisi (test)\\folder\\file - selesai... ? cafe",
    );
    // Only printable ASCII or newline remains
    expect(/^[\x20-\x7e\n]*$/.test(clean)).toBe(true);
  });

  it("handles >200 lines multi-page PDF with exact xref byte offsets and stream lengths", () => {
    const longSummaryLines = Array.from(
      { length: 240 },
      (_, idx) =>
        `Baris ${idx + 1} — Evaluasi “divisi” (test #${idx + 1}) & path C:\\data\\rekap_${idx + 1} • selesai…`,
    );
    const longTranscript = Array.from(
      { length: 60 },
      (_, idx) =>
        `[00:${String(idx).padStart(2, "0")}:10] Pembicara (${idx + 1}): Laporan “progres” – C:\\logs\\${idx + 1}`,
    ).join("\n");

    const bytes = buildMeetingRecapPdf({
      title: "Rekap Rapat Tahunan — PT Nusantara (Divisi IT\\Ops) “2026”",
      createdAt: new Date("2026-12-04T03:00:00.000Z"),
      summary: longSummaryLines.join("\n"),
      actionItems: Array.from(
        { length: 35 },
        (_, i) => `Tindak lanjut (${i + 1}) — verifikasi berkas C:\\docs\\${i}`,
      ),
      transcriptExcerpt: longTranscript,
    });

    const decoder = new TextDecoder("latin1");
    const text = decoder.decode(bytes);

    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text.endsWith("%%EOF\n")).toBe(true);

    // Parentheses & backslashes inside literal strings must be escaped
    expect(text).toContain("\\(test #1\\)");
    expect(text).toContain("C:\\\\data\\\\rekap_1");

    // Verify startxref points to exact `xref\n` byte offset
    const startXrefMatch = /startxref\n(\d+)\n%%EOF\n$/.exec(text);
    expect(startXrefMatch).not.toBeNull();
    const xrefOffset = Number(startXrefMatch![1]);
    expect(decoder.decode(bytes.slice(xrefOffset, xrefOffset + 5))).toBe(
      "xref\n",
    );

    // Parse xref header count and verify EVERY single object offset byte-for-byte
    const xrefTail = text.slice(xrefOffset);
    const xrefHeaderMatch = /^xref\n0 (\d+)\n/.exec(xrefTail);
    expect(xrefHeaderMatch).not.toBeNull();
    const size = Number(xrefHeaderMatch![1]);
    expect(size).toBeGreaterThanOrEqual(13); // > 4 pages => 4 + 2*pages >= 14

    const entries = [...xrefTail.matchAll(/^(\d{10}) (\d{5}) ([fn]) $/gm)];
    expect(entries).toHaveLength(size);
    expect(entries[0]![1]).toBe("0000000000");
    expect(entries[0]![2]).toBe("65535");
    expect(entries[0]![3]).toBe("f");

    for (let id = 1; id < size; id++) {
      const offset = Number(entries[id]![1]);
      expect(entries[id]![3]).toBe("n");
      const expectedHeader = `${id} 0 obj\n`;
      const actualHeader = decoder.decode(
        bytes.slice(offset, offset + expectedHeader.length),
      );
      expect(actualHeader).toBe(expectedHeader);
    }

    // Verify /Pages /Count and /Kids match generated pages
    const pageCount = (size - 5) / 2;
    expect(pageCount).toBeGreaterThanOrEqual(4);
    expect(text).toContain(`/Count ${pageCount} >>`);

    // Verify every content stream /Length matches exact byte length in buffer
    const streamRegex =
      /<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream\nendobj/g;
    const streams = [...text.matchAll(streamRegex)];
    expect(streams).toHaveLength(pageCount);
    const encoder = new TextEncoder();
    for (const m of streams) {
      const declaredLen = Number(m[1]);
      const body = m[2]!;
      expect(encoder.encode(body).length).toBe(declaredLen);
    }

    // Wrap lines sanity check with parentheses and backslashes
    const wrapped = wrapPdfLines("(abc) \\ def ".repeat(20), 40);
    expect(wrapped.every((l) => l.length <= 40)).toBe(true);
  });
});

describe("Gate 2 Challenger: Jitsi Config & Panel (src/lib/chat/jitsi.ts + jitsi-meeting-panel.tsx)", () => {
  it("rejects adversarial JITSI_DOMAIN values safely without throwing", () => {
    const adversarialCases: Array<Record<string, string | undefined>> = [
      { JITSI_DOMAIN: "javascript:alert(1)" },
      { JITSI_DOMAIN: "JAVASCRIPT:alert(document.cookie)" },
      { JITSI_DOMAIN: "data:text/html,<script>alert(1)</script>" },
      { JITSI_DOMAIN: "vbscript:msgbox(1)" },
      { JITSI_DOMAIN: "http://insecure.example", NODE_ENV: "production" },
      { JITSI_DOMAIN: "http://localhost:8443", NODE_ENV: "production" },
      { JITSI_DOMAIN: "" },
      { JITSI_DOMAIN: "   \t\n  " },
      { JITSI_DOMAIN: "meet.example.com\njavascript:alert(1)" },
      { JITSI_DOMAIN: "https://user:pass@meet.example.com" },
      { JITSI_DOMAIN: "singlelabelhost" },
    ];

    for (const env of adversarialCases) {
      expect(resolveJitsiConfig(env)).toEqual({ configured: false });
      const client = resolveJitsiClientConfig("org-1", "conv-1", env);
      expect(client.configured).toBe(false);
      expect(client.meetingUrl).toBeNull();
    }
  });

  it("sanitizes valid https://meet.example.com/path/ and strips query/hash", () => {
    expect(
      resolveJitsiConfig({ JITSI_DOMAIN: "https://meet.example.com/path/" }),
    ).toEqual({
      configured: true,
      domain: "meet.example.com",
      baseUrl: "https://meet.example.com/path",
    });

    expect(
      resolveJitsiConfig({
        JITSI_DOMAIN: "https://meet.example.com/path/?evil=1#frag",
      }),
    ).toEqual({
      configured: true,
      domain: "meet.example.com",
      baseUrl: "https://meet.example.com/path",
    });

    const quoted = resolveJitsiClientConfig("org-1", "conv-1", {
      JITSI_DOMAIN: 'https://meet.example.com/"onload="alert(1)',
    });
    expect(quoted.configured).toBe(true);
    if (quoted.configured) {
      expect(quoted.meetingUrl).not.toContain('"');
    }
  });

  it("renders JitsiMeetingPanel when unconfigured with zero fetch, zero iframe, and zero script", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const unconfigured = resolveJitsiClientConfig("org-1", "conv-1", {});
      const { container, unmount } = render(
        <JitsiMeetingPanel
          jitsi={unconfigured}
          open={true}
          onClose={() => {}}
        />,
      );

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(container.querySelectorAll("iframe")).toHaveLength(0);
      expect(container.querySelectorAll("script")).toHaveLength(0);
      expect(
        screen.getByText(/server Jitsi \(JITSI_DOMAIN\) belum dikonfigurasi/i),
      ).toBeInTheDocument();
      unmount();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("renders JitsiMeetingPanel iframe safely when configured without extra fetch or scripts", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const configured = resolveJitsiClientConfig("org-1", "conv-1", {
        JITSI_DOMAIN: "https://meet.example.com/path/",
      });
      const { container, unmount } = render(
        <JitsiMeetingPanel jitsi={configured} open={true} onClose={() => {}} />,
      );

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(container.querySelectorAll("script")).toHaveLength(0);
      const iframes = container.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      // M15: Non-predictable 128-bit HMAC room slug (never raw org-1 / conv-1).
      expect(src).toMatch(
        /^https:\/\/meet\.example\.com\/path\/openbizcrm-[0-9a-f]{32}$/,
      );
      expect(src).not.toContain("org1");
      expect(src).not.toContain("conv1");
      // L6: Sandboxed + no-referrer Jitsi iframe.
      expect(iframes[0].getAttribute("sandbox")).toContain("allow-scripts");
      expect(iframes[0].getAttribute("sandbox")).toContain("allow-same-origin");
      expect(iframes[0].getAttribute("referrerpolicy")).toBe("no-referrer");
      // M15: Rotating meetingToken rotates the room slug.
      const rotated = resolveJitsiClientConfig(
        "org-1",
        "conv-1",
        { JITSI_DOMAIN: "https://meet.example.com/path/" },
        "rotated-meeting-token",
      );
      expect(rotated.meetingUrl).not.toBe(configured.meetingUrl);
      unmount();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("Gate 2 Challenger: WhatsApp QR SVG (src/lib/whatsapp/qr-svg.ts)", () => {
  it("generates parseable ISO/IEC 18004 SVG for ~150-char Baileys-style QR payload with ,+/=", async () => {
    const baileysQr =
      "2@aBcDeFgH1234567890+/==,iJkLmNoPqRsTuVwX9876543210+/=,yZaBcDeFgHiJkLmN1234567890+/==,1733300000000==,1234567890+/=ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
    expect(baileysQr.length).toBeGreaterThanOrEqual(145);
    expect(baileysQr).toContain(",");
    expect(baileysQr).toContain("+");
    expect(baileysQr).toContain("/");
    expect(baileysQr).toContain("=");

    const svg = await renderQrSvg(baileysQr);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain("</svg>");
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("<image");

    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    expect(parsed.querySelector("parsererror")).toBeNull();
    const svgEl = parsed.querySelector("svg");
    expect(svgEl).not.toBeNull();
    const viewBox = svgEl?.getAttribute("viewBox") ?? "";
    const vbMatch = /^0 0 (\d+) (\d+)$/.exec(viewBox);
    expect(vbMatch).not.toBeNull();
    const gridSize = Number(vbMatch![1]);
    expect(gridSize).toBe(Number(vbMatch![2]));
    expect(gridSize).toBeGreaterThanOrEqual(33); // QR version >= 4 for ~140+ chars

    const paths = parsed.querySelectorAll("path");
    expect(paths.length).toBeGreaterThanOrEqual(1);
    const totalPathLen = [...paths].reduce(
      (sum, p) => sum + (p.getAttribute("d")?.length ?? 0),
      0,
    );
    expect(totalPathLen).toBeGreaterThan(200);
  });
});

describe("Gate 2 Challenger: HRM & Payroll Pure Boundaries", () => {
  it("enforces recruitment terminal states and rejects stage regression", () => {
    expect(canAdvanceCandidate("hired", "screening")).toBe(false);
    expect(canAdvanceCandidate("hired", "offer")).toBe(false);
    expect(canAdvanceCandidate("hired", "applied")).toBe(false);
    expect(canAdvanceCandidate("rejected", "screening")).toBe(false);
    expect(canAdvanceCandidate("offer", "interview")).toBe(false);
    expect(canAdvanceCandidate("interview", "screening")).toBe(false);
    expect(canAdvanceCandidate("screening", "applied")).toBe(false);
  });

  it("validates computeMonthlyInstallment boundaries and caps pure computePayslip loanDeduction so net >= 0", () => {
    expect(computeMonthlyInstallment(1, 1)).toBe(1);
    expect(computeMonthlyInstallment(10_000_000, 120)).toBe(83_334);
    expect(() => computeMonthlyInstallment(0, 1)).toThrow(ValidationError);
    expect(() => computeMonthlyInstallment(1_000_000, 0)).toThrow(
      ValidationError,
    );
    expect(() => computeMonthlyInstallment(1_000_000, 121)).toThrow(
      ValidationError,
    );
    expect(() => computeMonthlyInstallment(1_000_000, 1.5)).toThrow(
      ValidationError,
    );

    const capped = computePayslip({
      employeeId: "emp-1",
      name: "Budi",
      taxStatus: "TK0",
      baseSalary: 2_000_000,
      unpaidLeaveDays: 0,
      weekdayOvertimeHours: 0,
      restdayOvertimeHours: 0,
      monthsWorked: 12,
      includeThr: false,
      loanDeduction: 10_000_000,
    });
    expect(capped.net).toBe(0);
    expect(capped.loanDeduction).toBe(
      capped.gross -
        (capped.taxMonthly + capped.taxThr + capped.bpjs.employeeTotal),
    );

    const zeroGross = computePayslip({
      employeeId: "emp-1",
      name: "Budi",
      taxStatus: "TK0",
      baseSalary: 2_000_000,
      unpaidLeaveDays: 21,
      weekdayOvertimeHours: 0,
      restdayOvertimeHours: 0,
      monthsWorked: 12,
      includeThr: false,
      loanDeduction: 500_000,
    });
    expect(zeroGross.gross).toBe(0);
    expect(zeroGross.loanDeduction).toBe(0);
    expect(zeroGross.net).toBe(0);
  });
});

describe("Gate 2 Challenger: DB Concurrency & Integration Probes", () => {
  type Db = Awaited<ReturnType<() => Promise<typeof import("@/db")>>>["db"];
  let db!: Db;
  let createOrg!: typeof import("@/lib/repos/org-repo").createOrg;
  let createUser!: typeof import("@/lib/repos/user-repo").createUser;
  let addMember!: typeof import("@/lib/repos/member-repo").addMember;
  let createEmployee!: typeof import("@/lib/repos/hrm-repo").createEmployee;
  let waSvc!: typeof import("@/lib/whatsapp/service");
  let reviewSvc!: typeof import("@/lib/review/service");
  let payrollSvc!: typeof import("@/lib/payroll/service");

  const suffix = `${Date.now().toString(36)}-ch2`;
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    ({ db } = await import("@/db"));
    ({ createOrg } = await import("@/lib/repos/org-repo"));
    ({ createUser } = await import("@/lib/repos/user-repo"));
    ({ addMember } = await import("@/lib/repos/member-repo"));
    ({ createEmployee } = await import("@/lib/repos/hrm-repo"));
    waSvc = await import("@/lib/whatsapp/service");
    reviewSvc = await import("@/lib/review/service");
    payrollSvc = await import("@/lib/payroll/service");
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

  async function makeOrgWithUsers(tag: string) {
    const owner = await createUser({
      workosUserId: `ch2-owner-${tag}-${suffix}`,
      email: `ch2-owner-${tag}-${suffix}@test.local`,
      name: `Owner ${tag}`,
    });
    const member = await createUser({
      workosUserId: `ch2-member-${tag}-${suffix}`,
      email: `ch2-member-${tag}-${suffix}@test.local`,
      name: `Member ${tag}`,
    });
    createdUserIds.push(owner.id, member.id);
    const org = await createOrg(
      { name: `Org ${tag} ${suffix}`, slug: `ch2-${tag}-${suffix}` },
      owner.id,
    );
    createdOrgIds.push(org.id);
    await addMember(owner.id, org.id, member.id, "member");
    return { owner, member, org };
  }

  itDb(
    "WA dedupeKey: concurrent enqueueWhatsappMessage dedupes within org & allows same key across orgs",
    async () => {
      const orgA = await makeOrgWithUsers("wa-a");
      const orgB = await makeOrgWithUsers("wa-b");

      for (const o of [orgA, orgB]) {
        await waSvc.transitionWhatsappSession(o.owner.id, o.org.id, "qr");
        await waSvc.transitionWhatsappSession(
          o.owner.id,
          o.org.id,
          "connecting",
        );
        await waSvc.transitionWhatsappSession(
          o.owner.id,
          o.org.id,
          "connected",
        );
      }

      const sharedKey = `concurrent-dedupe-${suffix}`;
      const [resA, resB] = await Promise.all([
        Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            waSvc.enqueueWhatsappMessage(orgA.owner.id, orgA.org.id, {
              phone: "+62811111111",
              message: `Pesan A #${i}`,
              dedupeKey: sharedKey,
            }),
          ),
        ),
        Promise.all(
          Array.from({ length: 2 }, (_, i) =>
            waSvc.enqueueWhatsappMessage(orgB.owner.id, orgB.org.id, {
              phone: "+62811111111",
              message: `Pesan B #${i}`,
              dedupeKey: sharedKey,
            }),
          ),
        ),
      ]);

      expect(new Set(resA.map((r) => r.id)).size).toBe(1);
      expect(new Set(resB.map((r) => r.id)).size).toBe(1);
      expect(resA[0]!.id).not.toBe(resB[0]!.id);

      const rowsA = await db
        .select()
        .from(whatsappOutbox)
        .where(eq(whatsappOutbox.orgId, orgA.org.id));
      const rowsB = await db
        .select()
        .from(whatsappOutbox)
        .where(eq(whatsappOutbox.orgId, orgB.org.id));
      expect(rowsA).toHaveLength(1);
      expect(rowsB).toHaveLength(1);

      // Boundary checks: 128 chars OK, 129 chars rejected, blank normalized to null
      const maxKeyRow = await waSvc.enqueueWhatsappMessage(
        orgA.owner.id,
        orgA.org.id,
        {
          phone: "+62811111111",
          message: "Max key",
          dedupeKey: "k".repeat(128),
        },
      );
      expect(maxKeyRow.dedupeKey).toHaveLength(128);

      await expect(
        waSvc.enqueueWhatsappMessage(orgA.owner.id, orgA.org.id, {
          phone: "+62811111111",
          message: "Over max key",
          dedupeKey: "k".repeat(129),
        }),
      ).rejects.toThrow(ValidationError);

      const blank1 = await waSvc.enqueueWhatsappMessage(
        orgA.owner.id,
        orgA.org.id,
        { phone: "+62811111111", message: "Blank 1", dedupeKey: "   " },
      );
      const blank2 = await waSvc.enqueueWhatsappMessage(
        orgA.owner.id,
        orgA.org.id,
        { phone: "+62811111111", message: "Blank 2", dedupeKey: "   " },
      );
      expect(blank1.dedupeKey).toBeNull();
      expect(blank2.id).not.toBe(blank1.id);
    },
  );

  itDb(
    "createAnnouncement commits cleanly when waNotifyEnabled=false (even if WA connected) and when disconnected",
    async () => {
      const { owner, org } = await makeOrgWithUsers("ann-off");
      await db
        .update(organizations)
        .set({ waNotifyEnabled: false })
        .where(eq(organizations.id, org.id));
      await db.insert(employees).values({
        orgId: org.id,
        employeeNo: "ANN-1",
        name: "Karyawan OptIn",
        phone: "081234567890",
        waNotifyOptIn: true,
        baseSalary: 5_000_000,
      });

      // Connected session, but waNotifyEnabled=false
      await waSvc.transitionWhatsappSession(owner.id, org.id, "qr");
      await waSvc.transitionWhatsappSession(owner.id, org.id, "connecting");
      await waSvc.transitionWhatsappSession(owner.id, org.id, "connected");

      const ann1 = await reviewSvc.createAnnouncement(owner.id, org.id, {
        title: "Pengumuman Toggle Off",
        body: "Harus tetap tersimpan tanpa kirim WA.",
      });
      expect(ann1.id).toBeTruthy();
      expect(
        await db
          .select()
          .from(whatsappOutbox)
          .where(eq(whatsappOutbox.orgId, org.id)),
      ).toHaveLength(0);

      // Now enable waNotifyEnabled=true, but disconnect WA session
      await db
        .update(organizations)
        .set({ waNotifyEnabled: true })
        .where(eq(organizations.id, org.id));
      await waSvc.transitionWhatsappSession(owner.id, org.id, "disconnected");

      const ann2 = await reviewSvc.createAnnouncement(owner.id, org.id, {
        title: "Pengumuman WA Disconnected",
        body: "Harus tetap tersimpan saat sesi terputus.",
      });
      expect(ann2.id).toBeTruthy();
      expect(
        await db
          .select()
          .from(whatsappOutbox)
          .where(eq(whatsappOutbox.orgId, org.id)),
      ).toHaveLength(0);
    },
  );

  itDb(
    "concurrent recordSaving withdrawals cannot overdraw savings balance",
    async () => {
      const { owner, member, org } = await makeOrgWithUsers("sav-race");
      const emp = await createEmployee(owner.id, org.id, {
        employeeNo: "SAV-1",
        name: "Penabung",
        baseSalary: 6_000_000,
        linkedUserId: member.id,
      });

      await recordSaving(owner.id, org.id, {
        employeeId: emp.id,
        kind: "deposit",
        amount: 1_000_000,
        note: "Saldo awal",
      });

      // 5 concurrent withdrawals of 400k against 1M balance => max 2 succeed
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, (_, i) =>
          recordSaving(owner.id, org.id, {
            employeeId: emp.id,
            kind: "withdrawal",
            amount: 400_000,
            note: `Race #${i}`,
          }),
        ),
      );
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(2);
      expect(rejected).toHaveLength(3);
      for (const r of rejected) {
        expect(r.reason).toBeInstanceOf(ValidationError);
      }

      const summary = await getSavingsSummary(owner.id, org.id, emp.id);
      expect(summary.totalBalance).toBe(200_000);

      // 2 concurrent exact-remaining withdrawals of 200k => 1 succeeds, 1 rejects, balance 0
      const exactRace = await Promise.allSettled([
        recordSaving(owner.id, org.id, {
          employeeId: emp.id,
          kind: "withdrawal",
          amount: 200_000,
        }),
        recordSaving(owner.id, org.id, {
          employeeId: emp.id,
          kind: "withdrawal",
          amount: 200_000,
        }),
      ]);
      expect(exactRace.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(exactRace.filter((r) => r.status === "rejected")).toHaveLength(1);

      const finalSummary = await getSavingsSummary(owner.id, org.id, emp.id);
      expect(finalSummary.totalBalance).toBe(0);
    },
  );

  itDb(
    "recruitment: rejects hired->screening regression & prevents double-click onboardCandidate race",
    async () => {
      const { owner, org } = await makeOrgWithUsers("rec-race");
      const job = await createJobPosting(owner.id, org.id, {
        title: "Backend Engineer",
      });
      const cand = await addCandidate(owner.id, org.id, {
        jobId: job.id,
        name: "Rina Pelamar",
        email: "rina@example.com",
        phone: "081234567899",
      });

      await advanceCandidateStage(owner.id, org.id, cand.id, "screening");
      await advanceCandidateStage(owner.id, org.id, cand.id, "interview");
      await advanceCandidateStage(owner.id, org.id, cand.id, "offer");

      // Offer -> screening regression rejected
      await expect(
        advanceCandidateStage(owner.id, org.id, cand.id, "screening"),
      ).rejects.toThrow(ValidationError);

      // Concurrent double-click onboardCandidate => exactly 1 succeeds, 1 rejects
      const race = await Promise.allSettled([
        onboardCandidate(owner.id, org.id, cand.id, {
          employeeNo: "REC-001",
          baseSalary: 10_000_000,
          taxStatus: "TK0",
        }),
        onboardCandidate(owner.id, org.id, cand.id, {
          employeeNo: "REC-002",
          baseSalary: 10_000_000,
          taxStatus: "TK0",
        }),
      ]);
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(race.filter((r) => r.status === "rejected")).toHaveLength(1);
      const rejectedOnboard = race.find((r) => r.status === "rejected");
      expect(rejectedOnboard?.reason).toBeInstanceOf(ValidationError);

      // Sequential retry also rejected
      await expect(
        onboardCandidate(owner.id, org.id, cand.id, {
          employeeNo: "REC-003",
          baseSalary: 10_000_000,
        }),
      ).rejects.toThrow(ValidationError);

      // Hired -> screening regression rejected
      await expect(
        advanceCandidateStage(owner.id, org.id, cand.id, "screening"),
      ).rejects.toThrow(ValidationError);

      // Only 1 employee row created in this org
      const orgEmps = await db
        .select()
        .from(employees)
        .where(eq(employees.orgId, org.id));
      expect(orgEmps).toHaveLength(1);
    },
  );

  itDb(
    "reimbursement: concurrent markReimbursementPaid double-click allows only 1 disbursement",
    async () => {
      const { owner, member, org } = await makeOrgWithUsers("reimb-race");
      await createEmployee(owner.id, org.id, {
        employeeNo: "RMB-1",
        name: "Pemohon",
        baseSalary: 5_000_000,
        linkedUserId: member.id,
      });

      const { reimbursement } = await submitReimbursement(member.id, org.id, {
        kind: "kasbon",
        title: "Biaya perjalanan",
        amount: 300_000,
        expenseDate: "2026-12-04",
        approverId: owner.id,
      });
      await actReimbursementApproval(
        owner.id,
        org.id,
        reimbursement.id,
        "approve",
      );

      const race = await Promise.allSettled([
        markReimbursementPaid(owner.id, org.id, reimbursement.id),
        markReimbursementPaid(owner.id, org.id, reimbursement.id),
      ]);
      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(race.filter((r) => r.status === "rejected")).toHaveLength(1);
      expect(race.find((r) => r.status === "rejected")?.reason).toBeInstanceOf(
        ValidationError,
      );
    },
  );

  itDb(
    "runPayroll caps/skips loanDeduction when monthlyInstallment > net salary so net >= 0",
    async () => {
      const { owner, member, org } = await makeOrgWithUsers("pay-cap");
      const emp = await createEmployee(owner.id, org.id, {
        employeeNo: "CAP-1",
        name: "Gaji Kecil",
        taxStatus: "TK0",
        baseSalary: 3_000_000,
        hireDate: "2024-01-01",
        linkedUserId: member.id,
      });

      // Loan installment 5_000_000 > net salary (~2_880_000)
      const { loan: bigLoan } = await requestLoan(member.id, org.id, {
        principalAmount: 10_000_000,
        installmentsTotal: 2,
        purpose: "Pinjaman besar",
        approverId: owner.id,
      });
      expect(bigLoan.monthlyInstallment).toBe(5_000_000);
      await actLoanApproval(owner.id, org.id, bigLoan.id, "approve");

      // Smaller second loan 1_000_000 <= net salary
      const { loan: smallLoan } = await requestLoan(member.id, org.id, {
        principalAmount: 2_000_000,
        installmentsTotal: 2,
        purpose: "Pinjaman muat",
        approverId: owner.id,
      });
      expect(smallLoan.monthlyInstallment).toBe(1_000_000);
      await actLoanApproval(owner.id, org.id, smallLoan.id, "approve");

      const preview = await payrollSvc.previewPayrollTotals(org.id, 2026, 7);
      expect(preview.totalNet).toBeGreaterThanOrEqual(0);

      const run = await payrollSvc.runPayroll(owner.id, org.id, {
        year: 2026,
        month: 7,
      });
      expect(run.payslips).toHaveLength(1);
      const slip = run.payslips[0]!;
      expect(slip.net).toBeGreaterThanOrEqual(0);
      expect(slip.net).toBe(preview.totalNet);
      // Big loan skipped (not deducted, not marked paid); small loan deducted
      expect(slip.breakdown.loanDeduction).toBe(1_000_000);

      const { employeeLoans } = await import("@/db/schema");
      const [bigAfter] = await db
        .select()
        .from(employeeLoans)
        .where(and(eq(employeeLoans.id, bigLoan.id)));
      const [smallAfter] = await db
        .select()
        .from(employeeLoans)
        .where(and(eq(employeeLoans.id, smallLoan.id)));
      expect(bigAfter!.installmentsPaid).toBe(0);
      expect(bigAfter!.status).toBe("active");
      expect(smallAfter!.installmentsPaid).toBe(1);
      expect(smallAfter!.status).toBe("active");
      expect(emp.id).toBeTruthy();
    },
  );
});
