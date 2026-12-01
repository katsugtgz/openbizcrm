import { describe, it, expect, vi, beforeEach } from "vitest";

// Fake @/db malas seperti drizzle asli: query baru "dimulai" saat then
// dipanggil (await / Promise.all), lalu menunggu gerbang yang dikendalikan
// test. `started` merekam tabel yang query-nya sudah dimulai, sehingga test
// membedakan baca beruntun (waterfall) dari baca bersamaan.
interface Lazy {
  limit(): Lazy;
  then(
    done: (value: unknown) => unknown,
    fail?: (reason: unknown) => unknown,
  ): Promise<unknown>;
}

const fake = vi.hoisted(() => ({
  rows: new Map<unknown, unknown>(),
  started: [] as unknown[],
  gate: Promise.resolve() as Promise<void>,
}));

vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const rows = fake.rows.get(table) ?? [];
          const lazy: Lazy = {
            limit: () => lazy,
            then: (done, fail) => {
              fake.started.push(table);
              return fake.gate.then(() => rows).then(done, fail);
            },
          };
          return lazy;
        },
      }),
    }),
  },
}));

vi.mock("./service", () => ({
  enqueueWhatsappMessage: vi.fn(
    async (
      _userId: string,
      _orgId: string,
      input: { phone: string; message: string },
    ) => ({ id: `row-${input.phone}` }),
  ),
  maskPhone: vi.fn((phone: string) => phone),
}));

import { employees, organizations, whatsappSessions } from "@/db/schema";
import { enqueueWhatsappMessage } from "./service";
import {
  sendWaNotify,
  sendWaNotifyBatch,
  type HrNotifyEvent,
} from "./hr-notify";

const SINTA = {
  id: "e-sinta",
  name: "Sinta",
  phone: "081234567890",
  waNotifyOptIn: true,
};

const BUDI = { ...SINTA, id: "e-budi", name: "Budi", phone: "081234567891" };

const EVENT: HrNotifyEvent = {
  kind: "payroll_posted",
  employeeId: "e-sinta",
  year: 2026,
  month: 1,
};

/** Buka gerbang tiap query; kembalikan fungsi untuk membukanya. */
function closeGate(): () => void {
  let open!: () => void;
  fake.gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return open;
}

/** Biarkan seluruh microtask habis tanpa membuka gerbang. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  fake.rows.clear();
  fake.started.length = 0;
  fake.rows.set(organizations, [{ name: "PT Maju", waNotifyEnabled: true }]);
  fake.rows.set(whatsappSessions, [{ status: "connected" }]);
  fake.rows.set(employees, [SINTA]);
});

describe("baca konteks HR berjalan bersamaan", () => {
  it("sendWaNotify: org, sesi, dan karyawan dimulai sebelum salah satu selesai", async () => {
    const open = closeGate();
    const pending = sendWaNotify("u", "o", EVENT);
    await flush();
    expect(fake.started).toHaveLength(3);
    expect(fake.started).toEqual(
      expect.arrayContaining([organizations, whatsappSessions, employees]),
    );

    open();
    await expect(pending).resolves.toEqual({
      enqueued: true,
      outboxId: "row-6281234567890",
    });
    // Tidak ada baca ulang setelah gerbang terbuka.
    expect(fake.started).toHaveLength(3);
  });

  it("sendWaNotifyBatch: baca maju bersamaan, antrean tetap berurutan", async () => {
    fake.rows.set(employees, [BUDI, SINTA]);
    const events: HrNotifyEvent[] = [
      EVENT,
      { ...EVENT, employeeId: "e-budi" },
      { ...EVENT, employeeId: "e-org-lain" },
    ];
    const open = closeGate();
    // Urutan *waktu* antrean, bukan urutan pemanggilan: antrean paralel tetap
    // memanggil sesuai urutan events, tapi memulai yang kedua sebelum yang
    // pertama selesai — createdAt di outbox jadi tidak berurutan.
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstHold = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    vi.mocked(enqueueWhatsappMessage)
      .mockImplementationOnce(async (_userId, _orgId, input) => {
        order.push(`mulai ${input.phone}`);
        await firstHold;
        order.push(`selesai ${input.phone}`);
        // Baris outbox palsu: pemanggil hanya memakai id.
        return { id: `row-${input.phone}` } as never;
      })
      .mockImplementationOnce(async (_userId, _orgId, input) => {
        order.push(`mulai ${input.phone}`);
        return { id: `row-${input.phone}` } as never;
      });
    const pending = sendWaNotifyBatch("u", "o", events);
    await flush();
    expect(fake.started).toHaveLength(3);
    expect(fake.started).toEqual(
      expect.arrayContaining([organizations, whatsappSessions, employees]),
    );
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();

    open();
    await flush();
    // Bacaan sudah selesai dan antrean pertama masih ditahan: yang kedua
    // belum boleh dimulai.
    expect(order).toEqual(["mulai 6281234567890"]);

    releaseFirst();
    await expect(pending).resolves.toEqual([
      { enqueued: true, outboxId: "row-6281234567890" },
      { enqueued: true, outboxId: "row-6281234567891" },
      { enqueued: false, reason: "missing_phone" },
    ]);
    // Urutan antrean = urutan events (outbox dikuras FIFO menurut createdAt).
    expect(order).toEqual([
      "mulai 6281234567890",
      "selesai 6281234567890",
      "mulai 6281234567891",
    ]);
  });

  it("sendWaNotifyBatch: event kosong tetap tanpa antrean", async () => {
    fake.gate = Promise.resolve();
    await expect(sendWaNotifyBatch("u", "o", [])).resolves.toEqual([]);
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });
});
