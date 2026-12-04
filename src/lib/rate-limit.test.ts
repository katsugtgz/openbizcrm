import { beforeEach, describe, expect, it, vi } from "vitest";

const hdr = vi.hoisted(() => ({
  getHeaders: vi.fn<() => Promise<Map<string, string>>>(),
}));

vi.mock("next/headers", () => ({
  headers: hdr.getHeaders,
}));

import {
  __resetRateLimits,
  checkPublicThrottle,
  checkRateLimit,
} from "./rate-limit";

describe("checkRateLimit", () => {
  beforeEach(() => {
    __resetRateLimits();
  });

  it("allows up to limit and blocks with retryAfterSec >= 1", () => {
    expect(checkRateLimit("k", 2, 60_000, 0)).toEqual({
      ok: true,
      retryAfterSec: 0,
    });
    expect(checkRateLimit("k", 2, 60_000, 1)).toEqual({
      ok: true,
      retryAfterSec: 0,
    });
    const blocked = checkRateLimit("k", 2, 60_000, 2);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
  });

  it("resets count on new window and isolates different keys", () => {
    expect(checkRateLimit("a", 1, 100, 0).ok).toBe(true);
    expect(checkRateLimit("a", 1, 100, 50).ok).toBe(false);
    expect(checkRateLimit("b", 1, 100, 50).ok).toBe(true);
    expect(checkRateLimit("a", 1, 100, 100).ok).toBe(true);
  });

  it("evicts expired or oldest buckets under unique-key floods", () => {
    for (let i = 0; i < 10_050; i++) {
      expect(checkRateLimit(`flood-${i}`, 1, 60_000, 0).ok).toBe(true);
    }
    // Earlier evicted key gets a fresh bucket instead of leaking memory unboundedly.
    expect(checkRateLimit("flood-0", 1, 60_000, 10).ok).toBe(true);
  });
});

describe("checkPublicThrottle", () => {
  beforeEach(() => {
    __resetRateLimits();
    hdr.getHeaders.mockReset();
  });

  it("enforces per-IP (x-forwarded-for first entry) and global backstop without burning global when IP is exhausted", async () => {
    hdr.getHeaders.mockResolvedValue(
      new Map([["x-forwarded-for", "1.2.3.4, 5.6.7.8"]]),
    );

    // IP limit = 2, global limit = 3
    expect(await checkPublicThrottle("r", 2, "g", 3, 60_000, 0)).toBe(true);
    expect(await checkPublicThrottle("r", 2, "g", 3, 60_000, 1)).toBe(true);
    // 3rd attempt from same IP fails at requester layer and must NOT burn global bucket (remaining = 1)
    expect(await checkPublicThrottle("r", 2, "g", 3, 60_000, 2)).toBe(false);

    // Different IP via x-real-ip can still consume the 3rd global slot
    hdr.getHeaders.mockResolvedValue(new Map([["x-real-ip", "9.9.9.9"]]));
    expect(await checkPublicThrottle("r", 2, "g", 3, 60_000, 3)).toBe(true);
    // 4th attempt hits global backstop even from a new IP
    hdr.getHeaders.mockResolvedValue(new Map([["x-real-ip", "8.8.8.8"]]));
    expect(await checkPublicThrottle("r", 2, "g", 3, 60_000, 4)).toBe(false);
  });

  it("skips requester layer and relies on global backstop when headers are unavailable", async () => {
    hdr.getHeaders.mockRejectedValue(new Error("outside request scope"));

    expect(await checkPublicThrottle("r", 1, "g", 2, 60_000, 0)).toBe(true);
    expect(await checkPublicThrottle("r", 1, "g", 2, 60_000, 1)).toBe(true);
    expect(await checkPublicThrottle("r", 1, "g", 2, 60_000, 2)).toBe(false);
  });
});
