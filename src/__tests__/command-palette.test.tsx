import * as React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Command palette focus. A dismiss hands focus back to the element that had it
 * before the palette opened. A selection does not: the page being opened
 * decides where focus goes. Presses inside the palette that are not on the
 * search field must not take focus away from it, because Escape and Tab are
 * handled there. The record search is a server action, so it is replaced by a spy.
 */
const router = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/app/actions/palette-search", () => ({
  searchPaletteAction: vi.fn(async () => []),
}));

import {
  CommandPalette,
  CommandPaletteTrigger,
} from "@/components/palette/command-palette";

const INPUT = "Cari halaman atau record";
const DIALOG = "Pencarian cepat";

// Focus moves in and out through requestAnimationFrame.
function flushFrames() {
  act(() => {
    vi.advanceTimersByTime(20);
  });
}

function PaletteHarness() {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <CommandPaletteTrigger onOpen={() => setOpen(true)} />
      {/* Same markup as the main region in app-shell.tsx. */}
      <main id="main-content" tabIndex={-1} />
      <CommandPalette open={open} onOpenChange={setOpen} />
    </>
  );
}

function openFromTrigger() {
  render(<PaletteHarness />);
  const trigger = screen.getByRole("button", { name: /Buka pencarian cepat/ });
  trigger.focus();
  fireEvent.click(trigger);
  flushFrames();
  const input = screen.getByRole("combobox", { name: INPUT });
  expect(input).toHaveFocus();
  return { trigger, input, main: screen.getByRole("main") };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("CommandPalette focus", () => {
  it.each(["Escape", "backdrop"])(
    "gives focus back to the trigger after a dismiss by %s",
    (how) => {
      const { trigger, input } = openFromTrigger();
      if (how === "Escape") fireEvent.keyDown(input, { key: "Escape" });
      else {
        fireEvent.mouseDown(
          screen.getByRole("button", { name: "Tutup pencarian" }),
        );
      }
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull();

      flushFrames();
      expect(trigger).toHaveFocus();
    },
  );

  it("does not give focus back to the trigger after opening a page", () => {
    const { trigger, input } = openFromTrigger();
    fireEvent.change(input, { target: { value: "obrol" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(router.push).toHaveBeenCalledWith("/obrolan");
    // The header trigger must not pull focus away from the page that opens.
    flushFrames();
    expect(trigger).not.toHaveFocus();
  });

  it.each(["Enter", "mousedown"])(
    "moves focus to the main content after opening a page by %s",
    (how) => {
      const { input, main } = openFromTrigger();
      fireEvent.change(input, { target: { value: "obrol" } });
      if (how === "Enter") fireEvent.keyDown(input, { key: "Enter" });
      else {
        fireEvent.mouseDown(screen.getByRole("option", { name: /Obrolan/ }));
      }

      expect(router.push).toHaveBeenCalledWith("/obrolan");
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull();
      expect(main).toHaveFocus();
    },
  );

  it("keeps the search field focused when another part of the palette is pressed", () => {
    const { input } = openFromTrigger();
    const dialog = screen.getByRole("dialog", { name: DIALOG });

    for (const part of [
      dialog.firstElementChild as HTMLElement,
      screen.getByRole("listbox", { name: "Hasil pencarian" }),
      dialog.lastElementChild as HTMLElement,
    ]) {
      // preventDefault: the press must not move focus off the search field.
      expect(fireEvent.mouseDown(part)).toBe(false);
    }
    expect(fireEvent.mouseDown(input)).toBe(true);
    expect(input).toHaveFocus();
  });
});
