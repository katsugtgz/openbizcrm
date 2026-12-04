import { describe, it, expect, vi } from "vitest";
import {
  assertSeedAllowed,
  ensureRow,
  seedDayISO,
  seedWibPeriod,
} from "./seed";

describe("assertSeedAllowed (pure)", () => {
  it("refuses production without override", () => {
    expect(() => assertSeedAllowed({ NODE_ENV: "production" })).toThrow(
      /production/,
    );
  });

  it("allows production with ALLOW_SEED=1", () => {
    expect(() =>
      assertSeedAllowed({ NODE_ENV: "production", ALLOW_SEED: "1" }),
    ).not.toThrow();
  });

  it("allows dev/test/unset (CI runs unset)", () => {
    expect(() => assertSeedAllowed({ NODE_ENV: "development" })).not.toThrow();
    expect(() => assertSeedAllowed({ NODE_ENV: "test" })).not.toThrow();
    expect(() => assertSeedAllowed({})).not.toThrow();
  });
});

describe("ensureRow", () => {
  it("returns existing row without inserting or invoking onCreated", async () => {
    const existing = { id: "row-1", name: "Existing" };
    const find = vi.fn(async () => existing);
    const insert = vi.fn();
    const onCreated = vi.fn();

    await expect(ensureRow({ find, insert, onCreated })).resolves.toEqual({
      row: existing,
      created: false,
    });
    expect(find).toHaveBeenCalledTimes(1);
    expect(insert).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("inserts and invokes onCreated when row is absent", async () => {
    const inserted = { id: "row-2", name: "Created" };
    const find = vi.fn(async () => undefined);
    const insert = vi.fn(async () => inserted);
    const onCreated = vi.fn();

    await expect(ensureRow({ find, insert, onCreated })).resolves.toEqual({
      row: inserted,
      created: true,
    });
    expect(find).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(inserted);
  });

  it("re-reads without invoking onCreated when concurrent insert hits conflict", async () => {
    const raced = { id: "row-3", name: "Concurrent" };
    const find = vi
      .fn<() => Promise<typeof raced | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(raced);
    const insert = vi.fn(async () => undefined);
    const onCreated = vi.fn();

    await expect(ensureRow({ find, insert, onCreated })).resolves.toEqual({
      row: raced,
      created: false,
    });
    expect(find).toHaveBeenCalledTimes(2);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("throws when both insert and re-read return undefined", async () => {
    const find = vi.fn(async () => undefined);
    const insert = vi.fn(async () => undefined);

    await expect(ensureRow({ find, insert })).rejects.toThrow(/ensureRow/);
  });
});

describe("seedDayISO & seedWibPeriod (WIB UTC+7)", () => {
  it("rolls date, year, and month into the next WIB day at 17:30Z", () => {
    const ms = Date.parse("2026-12-31T17:30:00Z"); // 2027-01-01 00:30 WIB
    expect(seedDayISO(ms)).toBe("2027-01-01");
    expect(seedWibPeriod(ms)).toEqual({
      dateISO: "2027-01-01",
      year: 2027,
      month: 1,
    });
  });

  it("stays on the current WIB date right before midnight WIB (16:59:59Z)", () => {
    const ms = Date.parse("2026-12-31T16:59:59Z"); // 2026-12-31 23:59:59 WIB
    expect(seedDayISO(ms)).toBe("2026-12-31");
    expect(seedWibPeriod(ms)).toEqual({
      dateISO: "2026-12-31",
      year: 2026,
      month: 12,
    });
  });

  it("formats midday UTC timestamps accurately in WIB", () => {
    const ms = Date.parse("2026-06-15T05:00:00Z"); // 2026-06-15 12:00 WIB
    expect(seedDayISO(ms)).toBe("2026-06-15");
    expect(seedWibPeriod(ms)).toEqual({
      dateISO: "2026-06-15",
      year: 2026,
      month: 6,
    });
  });
});
