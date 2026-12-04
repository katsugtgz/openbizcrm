import { describe, expect, it, vi, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { useOpenTimeValue } from "./use-open-time-value";

// 23:50 on 28 Nov in Jakarta is 16:50Z; ten minutes later it is already the
// 29th there. The server value below is a day older, like a page that stayed
// open overnight.
const BEFORE_MIDNIGHT = new Date("2026-11-28T16:50:00Z");
const AFTER_MIDNIGHT = new Date("2026-11-28T17:10:00Z");

describe("useOpenTimeValue", () => {
  afterEach(() => vi.useRealTimers());

  it("shows the server value, reads the clock only when opened, and again on every open", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(BEFORE_MIDNIGHT);
    const read = vi.fn(() => jakartaDateISO(new Date()));
    const { result } = renderHook(() => useOpenTimeValue("2026-11-27", read));

    // Rendering reads no clock: the value from the server is shown.
    expect(read).not.toHaveBeenCalled();
    expect(result.current.value).toBe("2026-11-27");

    act(() => result.current.onOpen(true));
    expect(result.current.value).toBe("2026-11-28");
    act(() => result.current.onOpen(false));
    expect(read).toHaveBeenCalledTimes(1);

    // The page stayed open across midnight: the next opening must not carry
    // the date of the first one.
    vi.setSystemTime(AFTER_MIDNIGHT);
    act(() => result.current.onOpen(true));
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.value).toBe("2026-11-29");
  });
});
