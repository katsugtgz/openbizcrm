import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import type { WhatsappOutboxRow } from "@/db/schema";

// Pure loop logic test: sender di-mock, resolveOutbox via service butuh DB —
// drainOutbox dipanggil dengan sender stub & service di-mock module-level.
const resolveCalls: { id: string; ok: boolean; error?: string }[] = [];

const row = (
  id: string,
  attempts = 0,
  phone = `+628${id}`,
  message = `m-${id}`,
): WhatsappOutboxRow => ({
  id,
  orgId: "org-1",
  phone,
  message,
  status: "queued",
  attempts,
  lastError: null,
  sentAt: null,
  claimedAt: null,
  createdAt: new Date(),
});

const defaultRows: WhatsappOutboxRow[] = [
  row("row-1", 0, "+6281", "m1"),
  row("row-2", 0, "+6282", "m2"),
];

vi.mock("./service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./service")>();
  return {
    ...actual,
    listQueuedOutbox: vi.fn(async () => defaultRows),
    claimOutbox: vi.fn(async () => true),
    releaseClaimedOutbox: vi.fn(async () => true),
    reclaimStuckOutbox: vi.fn(async () => 0),
    resolveOutbox: vi.fn(
      async (
        _u: string,
        _o: string,
        r: { id: string; ok: boolean; error?: string },
      ) => {
        resolveCalls.push(r);
        return null;
      },
    ),
  };
});

import {
  DEFAULT_MIN_INTERVAL_MS,
  computeRetryBackoffMs,
  drainOutbox,
  resolveMinIntervalMs,
  resolveWorkerTransport,
  runWorker,
  stubSender,
} from "./worker";
import { BLAST_DEFAULT_RATE_PER_MINUTE, blastIntervalMs } from "./blast";
import { claimOutbox, listQueuedOutbox, reclaimStuckOutbox } from "./service";

beforeEach(() => {
  // Kembalikan implementasi default: mockResolvedValue di test lain bertahan.
  vi.mocked(claimOutbox).mockResolvedValue(true);
  vi.mocked(listQueuedOutbox).mockResolvedValue(defaultRows);
  vi.mocked(reclaimStuckOutbox).mockImplementation(async () => 0);
});

afterEach(() => {
  vi.useRealTimers();
});

const okSender = vi.fn<typeof stubSender>(async () => ({ ok: true }));

describe("worker drain (mocked service)", () => {
  it("memproses tiap queued dan meneruskan hasil sender", async () => {
    resolveCalls.length = 0;
    const sender = vi
      .fn<typeof stubSender>()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error("socket mati"));
    const n = await drainOutbox("user-1", "org-1", sender);
    expect(n).toBe(2);
    expect(sender).toHaveBeenCalledTimes(2);
    expect(resolveCalls).toEqual([
      { id: "row-1", ok: true },
      { id: "row-2", ok: false, error: "socket mati" },
    ]);
  });

  it("stub sender selalu sukses", async () => {
    expect(await stubSender("x", "y")).toEqual({ ok: true });
  });

  // Hardening P1: baris yang gagal diklaim TIDAK dikirim & tidak di-resolve.
  it("baris tidak terklaim (worker lain) dilewati tanpa send/resolve", async () => {
    resolveCalls.length = 0;
    // override mock daftar: hanya row yang terklaim yang diproses
    const { listQueuedOutbox, claimOutbox } = await import("./service");
    vi.mocked(listQueuedOutbox).mockResolvedValueOnce([
      {
        id: "row-1",
        orgId: "org-1",
        phone: "+6281",
        message: "m1",
        status: "queued",
        attempts: 0,
        lastError: null,
        sentAt: null,
        claimedAt: null,
        createdAt: new Date(),
      },
      {
        id: "row-2",
        orgId: "org-1",
        phone: "+6282",
        message: "m2",
        status: "queued",
        attempts: 0,
        lastError: null,
        sentAt: null,
        claimedAt: null,
        createdAt: new Date(),
      },
    ]);
    vi.mocked(claimOutbox).mockImplementation(
      async (_org: string, rowId: string) => rowId === "row-1",
    );
    const sender = vi.fn<typeof stubSender>().mockResolvedValue({ ok: true });
    const n = await drainOutbox("user-1", "org-1", sender);
    expect(n).toBe(1);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(resolveCalls).toEqual([{ id: "row-1", ok: true }]);
  });
});

describe("retry backoff outbox (issue #22)", () => {
  beforeEach(() => {
    okSender.mockClear();
  });

  it("baris yang pernah gagal (attempts > 0) baru diklaim setelah backoff", async () => {
    vi.useFakeTimers();
    vi.mocked(listQueuedOutbox).mockResolvedValue([row("row-1", 2)]);
    const drain = drainOutbox("u", "o", okSender, { retryBaseMs: 10 });
    await vi.advanceTimersByTimeAsync(19);
    expect(okSender).not.toHaveBeenCalled();
    // Klaim SETELAH jeda: lease tidak terpotong selama menunggu backoff.
    expect(claimOutbox).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await drain).toBe(1);
    expect(okSender).toHaveBeenCalledTimes(1);
  });

  it("backoff bawaan: 10 detik (percobaan ke-2), 40 detik (percobaan ke-4)", async () => {
    vi.useFakeTimers();
    vi.mocked(listQueuedOutbox).mockResolvedValue([
      row("row-1", 1),
      row("row-2", 3),
    ]);
    const drain = drainOutbox("u", "o", okSender);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(okSender).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(okSender).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(39_999);
    expect(okSender).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await drain).toBe(2);
  });

  it("backoff tidak menggantikan jeda pacing: keduanya dijumlahkan", async () => {
    vi.useFakeTimers();
    vi.mocked(listQueuedOutbox).mockResolvedValue([
      row("row-1", 0),
      row("row-2", 1),
    ]);
    const drain = drainOutbox("u", "o", okSender, {
      minIntervalMs: 30,
      retryBaseMs: 10,
    });
    await vi.advanceTimersByTimeAsync(39);
    expect(okSender).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await drain).toBe(2);
  });

  it("signal membatalkan jeda: drain berhenti tanpa mengirim sisa baris", async () => {
    vi.useFakeTimers();
    vi.mocked(listQueuedOutbox).mockResolvedValue([row("row-1"), row("row-2")]);
    const abort = new AbortController();
    const drain = drainOutbox("u", "o", okSender, {
      minIntervalMs: 60_000,
      signal: abort.signal,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(okSender).toHaveBeenCalledTimes(1);
    abort.abort();
    expect(await drain).toBe(1);
    expect(okSender).toHaveBeenCalledTimes(1);
  });
});

describe("runWorker (mocked service)", () => {
  it("memakai sender per org lewat senderForOrg", async () => {
    vi.useFakeTimers();
    vi.mocked(listQueuedOutbox).mockImplementation(async (orgId) => [
      row(`row-${orgId}`, 0, orgId === "org-a" ? "+6281111" : "+6282222"),
    ]);
    const senderA = vi.fn<typeof stubSender>(async () => ({ ok: true }));
    const senderB = vi.fn<typeof stubSender>(async () => ({ ok: true }));
    const abort = new AbortController();
    const done = runWorker("u", ["org-a", "org-b"], {
      intervalMs: 60_000,
      signal: abort.signal,
      senderForOrg: (orgId) => (orgId === "org-a" ? senderA : senderB),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(senderA.mock.calls.map((c) => c[0])).toEqual(["+6281111"]);
    expect(senderB.mock.calls.map((c) => c[0])).toEqual(["+6282222"]);
    abort.abort();
    // Keluar segera: jeda interval ikut dibatalkan signal.
    await done;
  });

  it("pacing dan signal diteruskan ke drain", async () => {
    vi.useFakeTimers();
    vi.mocked(listQueuedOutbox).mockResolvedValue([row("row-1"), row("row-2")]);
    const abort = new AbortController();
    const done = runWorker("u", "o", {
      intervalMs: 60_000,
      minIntervalMs: 50,
      signal: abort.signal,
      sender: okSender,
    });
    await vi.advanceTimersByTimeAsync(49);
    expect(okSender).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(okSender).toHaveBeenCalledTimes(2);
    abort.abort();
    await done;
  });

  it("reclaim saat start: tiap org dijalankan tanpa menunggu org sebelumnya", async () => {
    vi.useFakeTimers();
    // Reclaim org-a baru selesai setelah reclaim org-b dimulai. Kode yang
    // menunggu bergiliran akan menggantung: org-b tak pernah terpanggil.
    let mulaiB: () => void = () => {};
    const bDimulai = new Promise<void>((resolve) => {
      mulaiB = resolve;
    });
    vi.mocked(reclaimStuckOutbox).mockImplementation(async (orgId) => {
      if (orgId === "org-a") await bDimulai;
      else mulaiB();
      return 0;
    });
    const abort = new AbortController();
    const done = runWorker("u", ["org-a", "org-b"], {
      intervalMs: 60_000,
      signal: abort.signal,
      sender: okSender,
    });
    expect(vi.mocked(reclaimStuckOutbox).mock.calls.map((c) => c[0])).toEqual([
      "org-a",
      "org-b",
    ]);
    abort.abort();
    await done;
  });
});

describe("computeRetryBackoffMs (pure)", () => {
  it("eksponensial dari base: 1s, 2s, 4s, 8s", () => {
    expect(computeRetryBackoffMs(1, 1_000, 60_000)).toBe(1_000);
    expect(computeRetryBackoffMs(2, 1_000, 60_000)).toBe(2_000);
    expect(computeRetryBackoffMs(3, 1_000, 60_000)).toBe(4_000);
    expect(computeRetryBackoffMs(4, 1_000, 60_000)).toBe(8_000);
  });

  it("dibatasi maxMs", () => {
    expect(computeRetryBackoffMs(3, 30_000, 60_000)).toBe(60_000);
    expect(computeRetryBackoffMs(20, 1_000, 60_000)).toBe(60_000);
  });

  it("attempts 0 tidak membagi dua base", () => {
    expect(computeRetryBackoffMs(0, 1_000, 60_000)).toBe(1_000);
  });
});

describe("resolveWorkerTransport (pure)", () => {
  it("tanpa NODE_ENV=development eksplisit tidak pernah stub diam-diam", () => {
    expect(resolveWorkerTransport({})).toBe("baileys");
    expect(resolveWorkerTransport({ NODE_ENV: "production" })).toBe("baileys");
    expect(resolveWorkerTransport({ NODE_ENV: "test" })).toBe("baileys");
  });

  it("development tanpa Baileys: fallback stub", () => {
    expect(resolveWorkerTransport({ NODE_ENV: "development" })).toBe("stub");
  });

  it("development dengan WA_TRANSPORT=baileys atau WA_AUTH_DIR: baileys", () => {
    expect(
      resolveWorkerTransport({
        NODE_ENV: "development",
        WA_TRANSPORT: "baileys",
      }),
    ).toBe("baileys");
    expect(
      resolveWorkerTransport({
        NODE_ENV: "development",
        WA_AUTH_DIR: ".wa-auth",
      }),
    ).toBe("baileys");
  });

  it("WA_TRANSPORT=stub eksplisit menang di development", () => {
    expect(
      resolveWorkerTransport({
        NODE_ENV: "development",
        WA_TRANSPORT: "stub",
        WA_AUTH_DIR: ".wa-auth",
      }),
    ).toBe("stub");
  });

  it("WA_TRANSPORT=stub di luar development (termasuk produksi) ditolak", () => {
    expect(() =>
      resolveWorkerTransport({ NODE_ENV: "production", WA_TRANSPORT: "stub" }),
    ).toThrow(/stub/);
    expect(() =>
      resolveWorkerTransport({ NODE_ENV: "staging", WA_TRANSPORT: "stub" }),
    ).toThrow(/stub/);
    expect(() => resolveWorkerTransport({ WA_TRANSPORT: "stub" })).toThrow(
      /development/,
    );
  });

  it("WA_TRANSPORT yang tidak dikenal ditolak, bukan jatuh ke stub", () => {
    expect(() =>
      resolveWorkerTransport({
        NODE_ENV: "development",
        WA_TRANSPORT: "Baileys",
      }),
    ).toThrow(/WA_TRANSPORT/);
  });
});

describe("resolveMinIntervalMs (pure)", () => {
  it("bawaan selaras dengan blastIntervalMs(BLAST_DEFAULT_RATE_PER_MINUTE); WA_MIN_INTERVAL_MS positif menimpa", () => {
    expect(DEFAULT_MIN_INTERVAL_MS).toBe(
      blastIntervalMs(BLAST_DEFAULT_RATE_PER_MINUTE),
    );
    expect(resolveMinIntervalMs({})).toBe(DEFAULT_MIN_INTERVAL_MS);
    expect(resolveMinIntervalMs({ WA_MIN_INTERVAL_MS: "5000" })).toBe(5_000);
  });

  it("nilai tidak sah (0, negatif, bukan angka) kembali ke DEFAULT_MIN_INTERVAL_MS — tanpa pacing dilarang", () => {
    expect(resolveMinIntervalMs({ WA_MIN_INTERVAL_MS: "0" })).toBe(
      DEFAULT_MIN_INTERVAL_MS,
    );
    expect(resolveMinIntervalMs({ WA_MIN_INTERVAL_MS: "-5" })).toBe(
      DEFAULT_MIN_INTERVAL_MS,
    );
    expect(resolveMinIntervalMs({ WA_MIN_INTERVAL_MS: "cepat" })).toBe(
      DEFAULT_MIN_INTERVAL_MS,
    );
  });
});
