import { beforeEach, describe, expect, it, vi } from "vitest";
import { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { whatsappOutbox, whatsappSessions } from "@/db/schema";

type Row = Record<string, unknown>;

const dialect = new PgDialect();

const fake = vi.hoisted(() => {
  const order: string[] = [];
  const locks: Array<{ sql: string; params: unknown[] }> = [];
  const inserts: Row[][] = [];
  const sessionUpdates: Row[] = [];
  let sessionRow: Row | null = {
    id: "session-1",
    orgId: "11111111-1111-4111-8111-111111111111",
    status: "connected",
    qrCode: null,
    phone: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  let conflictRaceRow: Row | null = null;
  let txCount = 0;

  const makeSelectBuilder = (exec: { fromCalled?: boolean }) => ({
    from: () => {
      exec.fromCalled = true;
      const chain = {
        where: () => chain,
        limit: () => ({
          for: async () => (sessionRow ? [{ ...sessionRow }] : []),
          then: (
            done: (rows: Row[]) => unknown,
            fail?: (err: unknown) => unknown,
          ) =>
            Promise.resolve(sessionRow ? [{ ...sessionRow }] : []).then(
              done,
              fail,
            ),
        }),
      };
      return chain;
    },
  });

  const makeInsertBuilder = (table: unknown, inTx: boolean) => ({
    values: (rows: Row | Row[]) => {
      if (table === whatsappSessions) {
        return {
          onConflictDoNothing: () => ({
            returning: async () => {
              if (conflictRaceRow) {
                sessionRow = { ...conflictRaceRow };
                conflictRaceRow = null;
                return [];
              }
              const val = Array.isArray(rows) ? rows[0]! : rows;
              const created: Row = {
                id: "session-created",
                status: "disconnected",
                qrCode: null,
                phone: null,
                createdAt: new Date(),
                updatedAt: new Date(),
                ...val,
              };
              sessionRow = created;
              return [{ ...created }];
            },
          }),
        };
      }
      return {
        returning: async () => {
          const list = Array.isArray(rows) ? rows : [rows];
          if (inTx) order.push("insert");
          inserts.push(list);
          return list.map((r, i) => ({ id: `outbox-${i + 1}`, ...r }));
        },
      };
    },
  });

  const tx = {
    execute: async (query: SQL) => {
      order.push("lock");
      locks.push(new PgDialect().sqlToQuery(query));
    },
    select: () => {
      order.push("session");
      return makeSelectBuilder({});
    },
    insert: (table: unknown) => makeInsertBuilder(table, true),
    update: (table: unknown) => ({
      set: (patch: Row) => ({
        where: () => ({
          returning: async () => {
            if (table === whatsappSessions && sessionRow) {
              sessionRow = { ...sessionRow, ...patch };
              sessionUpdates.push(patch);
              return [{ ...sessionRow }];
            }
            return [];
          },
        }),
      }),
    }),
  };

  return {
    order,
    locks,
    inserts,
    sessionUpdates,
    get sessionRow() {
      return sessionRow;
    },
    set sessionRow(v: Row | null) {
      sessionRow = v;
    },
    set conflictRaceRow(v: Row | null) {
      conflictRaceRow = v;
    },
    get txCount() {
      return txCount;
    },
    resetTxCount() {
      txCount = 0;
    },
    db: {
      select: () => makeSelectBuilder({}),
      insert: (table: unknown) => makeInsertBuilder(table, false),
      transaction: async (run: (handle: typeof tx) => Promise<unknown>) => {
        txCount += 1;
        return run(tx);
      },
    },
  };
});

vi.mock("@/db", () => ({ db: fake.db }));
vi.mock("@/lib/org-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/org-scope")>();
  return {
    ...actual,
    requireOrgRole: vi.fn(async () => ({ role: "member" as const })),
  };
});
vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: vi.fn(async () => ({})),
}));

import { NotFoundError } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  InvalidWhatsappTransitionError,
  WHATSAPP_TRANSITIONS,
  canTransition,
  enqueueWhatsappBatch,
  enqueueWhatsappMessage,
  isValidPhone,
  maskPhone,
  nextWhatsappStatus,
  normalizePhone,
  phoneToJid,
  redactSenderError,
  requireSession,
  transitionWhatsappSession,
  type WhatsappStatus,
} from "./service";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

const createdAtSql = (row: Row) => {
  if (!(row.createdAt instanceof SQL)) {
    return { sql: String(row.createdAt), params: [] };
  }
  const { sql, params } = dialect.sqlToQuery(row.createdAt);
  return { sql, params };
};

beforeEach(() => {
  vi.clearAllMocks();
  fake.order.length = 0;
  fake.locks.length = 0;
  fake.inserts.length = 0;
  fake.sessionUpdates.length = 0;
  fake.conflictRaceRow = null;
  fake.resetTxCount();
  fake.sessionRow = {
    id: "session-1",
    orgId: ORG,
    status: "connected",
    qrCode: null,
    phone: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  expect(whatsappOutbox).toBeDefined();
  expect(whatsappSessions).toBeDefined();
});

describe("canonical phone utilities (pure)", () => {
  it("normalizePhone: 0... -> 62..., strips spacing/punctuation, keeps +", () => {
    expect(normalizePhone("0812-3456 789")).toBe("628123456789");
    expect(normalizePhone("+62 812 3456 789")).toBe("+628123456789");
    expect(normalizePhone("62812")).toBe("62812");
    expect(normalizePhone("  ")).toBe("");
    expect(normalizePhone("(021) 555-1234")).toBe("62215551234");
  });

  it("isValidPhone: accepts 7-16 digits after normalization", () => {
    expect(isValidPhone("0812345678")).toBe(true);
    expect(isValidPhone("123456")).toBe(false);
    expect(isValidPhone("1".repeat(17))).toBe(false);
    expect(isValidPhone("bukan-nomor")).toBe(false);
  });

  it("phoneToJid: normalizes 08 / +628 / 628 and rejects invalid input", () => {
    const jid = "6281234567890@s.whatsapp.net";
    expect(phoneToJid("081234567890")).toBe(jid);
    expect(phoneToJid("+6281234567890")).toBe(jid);
    expect(phoneToJid("6281234567890")).toBe(jid);
    expect(phoneToJid("+62 812-3456-7890")).toBe(jid);
    expect(phoneToJid("")).toBeNull();
    expect(phoneToJid("   ")).toBeNull();
    expect(phoneToJid("123")).toBeNull();
    expect(phoneToJid("bukan-nomor")).toBeNull();
  });

  it("maskPhone & redactSenderError hide PII digits", () => {
    expect(maskPhone("+628123456789")).toBe("+********6789");
    expect(maskPhone("1234")).toBe("****");
    expect(redactSenderError("gagal kirim ke +62812-3456-789: timeout")).toBe(
      "gagal kirim ke +********6789: timeout",
    );
  });
});

describe("whatsapp session state machine (honest)", () => {
  it("forward path: disconnected -> qr -> connecting -> connected", () => {
    expect(nextWhatsappStatus("disconnected", "qr")).toBe("qr");
    expect(nextWhatsappStatus("qr", "connecting")).toBe("connecting");
    expect(nextWhatsappStatus("connecting", "connected")).toBe("connected");
  });

  it("honest saved-creds reconnect and QR refresh transitions", () => {
    expect(canTransition("disconnected", "connected")).toBe(true);
    expect(nextWhatsappStatus("disconnected", "connected")).toBe("connected");
    expect(canTransition("qr", "qr")).toBe(true);
    expect(nextWhatsappStatus("qr", "qr")).toBe("qr");
  });

  it("disconnect from any status is valid", () => {
    expect(nextWhatsappStatus("qr", "disconnected")).toBe("disconnected");
    expect(nextWhatsappStatus("connecting", "disconnected")).toBe(
      "disconnected",
    );
    expect(nextWhatsappStatus("connected", "disconnected")).toBe(
      "disconnected",
    );
    expect(nextWhatsappStatus("disconnected", "disconnected")).toBe(
      "disconnected",
    );
  });

  it("invalid jumps and unknown statuses throw InvalidWhatsappTransitionError", () => {
    expect(() => nextWhatsappStatus("disconnected", "connecting")).toThrow(
      InvalidWhatsappTransitionError,
    );
    expect(() => nextWhatsappStatus("qr", "connected")).toThrow(
      InvalidWhatsappTransitionError,
    );
    expect(() => nextWhatsappStatus("connecting", "qr")).toThrow(
      InvalidWhatsappTransitionError,
    );
    expect(() => nextWhatsappStatus("connected", "qr")).toThrow(
      InvalidWhatsappTransitionError,
    );
    expect(() => nextWhatsappStatus("connected", "connecting")).toThrow(
      InvalidWhatsappTransitionError,
    );
    expect(() => nextWhatsappStatus("connected", "connected")).toThrow(
      InvalidWhatsappTransitionError,
    );
    expect(() =>
      nextWhatsappStatus("connected", "broken" as WhatsappStatus),
    ).toThrow(InvalidWhatsappTransitionError);
  });

  it("explicit transition map includes disconnected -> connected and qr -> qr", () => {
    expect(WHATSAPP_TRANSITIONS.get("disconnected")).toEqual([
      "qr",
      "connected",
      "disconnected",
    ]);
    expect(WHATSAPP_TRANSITIONS.get("qr")).toEqual([
      "qr",
      "connecting",
      "disconnected",
    ]);
  });
});

describe("requireSession & transitionWhatsappSession", () => {
  it("requireSession lazy-creates missing session and handles conflict race", async () => {
    fake.sessionRow = null;
    const created = await requireSession(ORG);
    expect(created.status).toBe("disconnected");
    expect(created.orgId).toBe(ORG);

    fake.sessionRow = null;
    fake.conflictRaceRow = {
      id: "session-winner",
      orgId: ORG,
      status: "qr",
      qrCode: "QR-RACE",
      phone: null,
    };
    const raced = await requireSession(ORG);
    expect(raced.id).toBe("session-winner");
    expect(raced.status).toBe("qr");

    fake.sessionRow = null;
    fake.conflictRaceRow = {
      id: "tmp",
      orgId: ORG,
      status: "disconnected",
    };
    // Simulate conflict where re-read also returns nothing.
    const origSelect = fake.db.select;
    let calls = 0;
    fake.db.select = () => {
      calls += 1;
      if (calls >= 2) {
        fake.sessionRow = null;
      }
      return origSelect();
    };
    try {
      await expect(requireSession(ORG)).rejects.toThrow(NotFoundError);
    } finally {
      fake.db.select = origSelect;
    }
  });

  it("disconnected -> connected: 1 tx, wa:org lock, sets phone, clears qrCode, 1 audit", async () => {
    fake.sessionRow = {
      id: "session-1",
      orgId: ORG,
      status: "disconnected",
      qrCode: "stale-qr",
      phone: null,
    };
    const updated = await transitionWhatsappSession(USER, ORG, "connected", {
      phone: "6281234567890",
    });
    expect(fake.txCount).toBe(1);
    expect(fake.locks[0]?.params).toEqual([`wa:${ORG}`]);
    expect(updated.status).toBe("connected");
    expect(updated.phone).toBe("6281234567890");
    expect(updated.qrCode).toBeNull();
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "whatsapp.session.transition",
      entity: "whatsapp_session",
      entityId: "session-1",
      metadata: { from: "disconnected", to: "connected" },
    });
  });

  it("qr -> qr: updates qrCode in 1 tx under wa:org lock without duplicate status audit", async () => {
    fake.sessionRow = {
      id: "session-1",
      orgId: ORG,
      status: "qr",
      qrCode: "QR-1",
      phone: null,
    };
    const updated = await transitionWhatsappSession(USER, ORG, "qr", {
      qrCode: "QR-2",
    });
    expect(fake.txCount).toBe(1);
    expect(fake.locks[0]?.params).toEqual([`wa:${ORG}`]);
    expect(updated.status).toBe("qr");
    expect(updated.qrCode).toBe("QR-2");
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("qr -> connecting: clears qrCode and writes 1 audit row", async () => {
    fake.sessionRow = {
      id: "session-1",
      orgId: ORG,
      status: "qr",
      qrCode: "QR-1",
      phone: null,
    };
    const updated = await transitionWhatsappSession(USER, ORG, "connecting");
    expect(updated.status).toBe("connecting");
    expect(updated.qrCode).toBeNull();
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      metadata: { from: "qr", to: "connecting" },
    });
  });

  it("invalid transition rejects without update or audit", async () => {
    fake.sessionRow = {
      id: "session-1",
      orgId: ORG,
      status: "qr",
      qrCode: "QR-1",
      phone: null,
    };
    await expect(
      transitionWhatsappSession(USER, ORG, "connected"),
    ).rejects.toThrow(InvalidWhatsappTransitionError);
    expect(fake.sessionUpdates).toHaveLength(0);
    expect(recordAudit).not.toHaveBeenCalled();
  });
});

describe("enqueue created_at", () => {
  it("stamps single and batch rows from clock_timestamp() read after the queue lock", async () => {
    await enqueueWhatsappMessage(USER, ORG, {
      phone: "+6281",
      message: "satu",
    });
    await enqueueWhatsappBatch(
      USER,
      ORG,
      [
        { phone: "+6282", message: "dua" },
        { phone: "+6283", message: "tiga" },
      ],
      { action: "whatsapp.batch.test", metadata: {} },
    );

    expect(fake.inserts.flat().map(createdAtSql)).toEqual([
      { sql: "clock_timestamp()", params: [] },
      {
        sql: "clock_timestamp() + $1 * interval '1 microsecond'",
        params: [0],
      },
      {
        sql: "clock_timestamp() + $1 * interval '1 microsecond'",
        params: [1],
      },
    ]);
    expect(fake.order).toEqual([
      "lock",
      "session",
      "insert",
      "lock",
      "session",
      "insert",
    ]);
    expect(fake.locks.map((l) => l.params)).toEqual([
      [`wa:${ORG}`],
      [`wa:${ORG}`],
    ]);
  });
});
