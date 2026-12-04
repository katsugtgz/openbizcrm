import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./service")>();
  return {
    ...actual,
    listQueuedOutbox: vi.fn(async () => [
      { id: "row-1", phone: "+6281", message: "m1" },
      { id: "row-2", phone: "+6282", message: "m2" },
      { id: "row-3", phone: "+6283", message: "m3" },
    ]),
    claimOutbox: vi.fn(async () => true),
    releaseClaimedOutbox: vi.fn(async () => true),
    resolveOutbox: vi.fn(async () => null),
  };
});

import { drainOutbox, stubSender } from "./worker";
import { listQueuedOutbox } from "./service";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("drainOutbox pacing (mocked service)", () => {
  it("maxMessagesPerDrain membatasi pesan per putaran (FIFO: depan dulu)", async () => {
    const sender = vi.fn<typeof stubSender>(async () => ({ ok: true }));
    const n = await drainOutbox("u", "o", sender, { maxMessagesPerDrain: 2 });
    expect(n).toBe(2);
    expect(sender).toHaveBeenCalledTimes(2);
    // FIFO: dua baris pertama yang diproses.
    expect(sender.mock.calls[0]?.[0]).toBe("+6281");
    expect(sender.mock.calls[1]?.[0]).toBe("+6282");
    expect(listQueuedOutbox).toHaveBeenCalledTimes(1);
  });

  it("maxMessagesPerDrain=0 tidak mengirim apa pun", async () => {
    const sender = vi.fn<typeof stubSender>(async () => ({ ok: true }));
    expect(await drainOutbox("u", "o", sender, { maxMessagesPerDrain: 0 })).toBe(
      0,
    );
    expect(sender).not.toHaveBeenCalled();
  });

  it("minIntervalMs menjeda antar-kirim (total >= (n-1)*interval)", async () => {
    const sender = vi.fn<typeof stubSender>(async () => ({ ok: true }));
    const start = Date.now();
    const n = await drainOutbox("u", "o", sender, { minIntervalMs: 30 });
    const elapsed = Date.now() - start;
    expect(n).toBe(3);
    expect(elapsed).toBeGreaterThanOrEqual(55); // 2 jeda x 30ms, toleransi timer
  });

  it("tanpa pacing: perilaku lama (semua diproses, tanpa jeda)", async () => {
    const sender = vi.fn<typeof stubSender>(async () => ({ ok: true }));
    const start = Date.now();
    const n = await drainOutbox("u", "o", sender);
    expect(n).toBe(3);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
