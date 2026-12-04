import { act, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { SensorContext } from "@dnd-kit/core";

/**
 * Deal board: total value per stage, where focus sits after a card is moved,
 * and keyboard movement. dnd-kit is replaced by a stand-in that only hands
 * drag events to the component (the overlay renders its children), and the
 * server action is replaced by a spy.
 */
type DragStart = (event: { active: { id: string } }) => void;
type DragEnd = (event: {
  active: { id: string };
  over: { id: string };
}) => void;
type Speak = (event: {
  active: { id: string };
  over?: { id: string };
}) => string | undefined;
const dnd = vi.hoisted(() => ({
  handlers: null as null | {
    onDragStart: DragStart;
    onDragEnd: DragEnd;
    onDragCancel: DragStart;
  },
  accessibility: null as null | { announcements: Record<string, Speak> },
}));

vi.mock("@dnd-kit/core", async () => {
  const { createElement } = await import("react");
  return {
    DndContext: (props: {
      children: unknown;
      onDragStart: DragStart;
      onDragEnd: DragEnd;
      onDragCancel: DragStart;
      accessibility?: unknown;
    }) => {
      dnd.handlers = props;
      dnd.accessibility = props.accessibility as never;
      return createElement("div", null, props.children as never);
    },
    DragOverlay: ({ children }: { children: unknown }) =>
      createElement("div", null, children as never),
    KeyboardSensor: class {},
    PointerSensor: class {},
    useSensor: () => ({}),
    useSensors: (...sensors: unknown[]) => sensors,
    useDraggable: () => ({
      attributes: { role: "button", tabIndex: 0 },
      listeners: {},
      setNodeRef: () => {},
      isDragging: false,
    }),
    useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  };
});
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/app/(app)/crm/actions", () => ({
  closeDealAction: vi.fn(),
  moveDealAction: vi.fn(),
}));

import { moveDealAction } from "@/app/(app)/crm/actions";
import { DealBoard } from "@/app/(app)/crm/deal-board";
import { stageJumpCoordinateGetter } from "@/app/(app)/crm/stage-jump";

type Deal = ComponentProps<typeof DealBoard>["deals"][number];
type Stage = ComponentProps<typeof DealBoard>["stages"][number];

const ORG = "22222222-2222-4222-8222-222222222222";
const stage = (id: string, name: string): Stage => ({
  id,
  orgId: ORG,
  pipelineId: "p1",
  name,
  position: 0,
});
const deal = (id: string, stageId: string, value: number): Deal => ({
  id,
  orgId: ORG,
  pipelineId: "p1",
  stageId,
  companyId: "c1",
  contactId: null,
  ownerUserId: null,
  title: `Ekspansi ${id}`,
  value,
  status: "open",
  quotationStatus: "draft",
  closedAt: null,
  createdAt: new Date("2026-11-01T00:00:00Z"),
  companyName: "PT Contoh",
});
const gripOf = (id: string) =>
  screen.getByRole("button", { name: `Seret deal Ekspansi ${id}` });
const STAGES = [stage("s1", "Leads Baru"), stage("s2", "Negosiasi")];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("deal board", () => {
  it("a stage total above the safe integer limit shows — instead of failing the page", () => {
    // Tiap deal masih valid (≤ MAX_SAFE_INTEGER); jumlah di tahap itu tidak.
    render(
      <DealBoard
        stages={[stage("s1", "Leads Baru")]}
        deals={[
          deal("d1", "s1", 5_000_000_000_000_000),
          deal("d2", "s1", 5_000_000_000_000_000),
        ]}
      />,
    );

    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getAllByText("Rp5.000.000.000.000.000")).toHaveLength(2);
  });

  it("focus returns to the moved deal once the board shows it in the new stage", async () => {
    vi.mocked(moveDealAction).mockResolvedValue({ ok: true });
    const { rerender } = render(
      <DealBoard stages={STAGES} deals={[deal("d1", "s1", 1_000_000)]} />,
    );
    gripOf("d1").focus();
    act(() =>
      dnd.handlers!.onDragEnd({ active: { id: "d1" }, over: { id: "s2" } }),
    );
    await waitFor(() =>
      expect(moveDealAction).toHaveBeenCalledWith("d1", "s2"),
    );

    // Refresh dari server memasang kartu di kolom baru; tombol lama sudah lepas.
    rerender(
      <DealBoard stages={STAGES} deals={[deal("d1", "s2", 1_000_000)]} />,
    );
    expect(gripOf("d1")).toHaveFocus();
  });

  it("leaves focus alone when the user already moved to another card before the board refreshes", async () => {
    vi.mocked(moveDealAction).mockResolvedValue({ ok: true });
    const { rerender } = render(
      <DealBoard
        stages={STAGES}
        deals={[deal("d1", "s1", 1_000_000), deal("d2", "s1", 2_000_000)]}
      />,
    );
    gripOf("d1").focus();
    act(() =>
      dnd.handlers!.onDragEnd({ active: { id: "d1" }, over: { id: "s2" } }),
    );
    await waitFor(() => expect(moveDealAction).toHaveBeenCalled());
    // Selama refresh berjalan, pengguna sudah menekan Tab ke kartu lain.
    gripOf("d2").focus();

    rerender(
      <DealBoard
        stages={STAGES}
        deals={[deal("d1", "s2", 1_000_000), deal("d2", "s1", 2_000_000)]}
      />,
    );
    expect(gripOf("d2")).toHaveFocus();
  });

  it("Escape during a drag hides the lifted card", () => {
    render(<DealBoard stages={STAGES} deals={[deal("d1", "s1", 1_000_000)]} />);
    act(() => dnd.handlers!.onDragStart({ active: { id: "d1" } }));
    // The lifted card shows in the overlay next to the original card.
    expect(screen.getAllByText("Ekspansi d1")).toHaveLength(2);

    act(() => dnd.handlers!.onDragCancel({ active: { id: "d1" } }));
    expect(screen.getAllByText("Ekspansi d1")).toHaveLength(1);
  });

  it("tells screen readers the deal title and the stage name, never internal ids", () => {
    render(
      <DealBoard
        stages={STAGES}
        deals={[{ ...deal("d1", "s1", 1_000_000), title: "Ekspansi" }]}
      />,
    );
    const say = dnd.accessibility!.announcements;

    const lines = [
      say.onDragStart({ active: { id: "d1" } }),
      say.onDragOver({ active: { id: "d1" }, over: { id: "s2" } }),
      say.onDragEnd({ active: { id: "d1" }, over: { id: "s2" } }),
      say.onDragCancel({ active: { id: "d1" } }),
    ];

    expect(lines).toEqual([
      "Deal Ekspansi diangkat.",
      "Di atas tahap Negosiasi.",
      "Deal Ekspansi diletakkan di tahap Negosiasi.",
      "Pemindahan deal Ekspansi dibatalkan.",
    ]);
    for (const line of lines) {
      expect(line).not.toContain("d1");
      expect(line).not.toContain("s2");
    }
  });
});

// Test board: three columns in a row, each column 258 px to the right of
// the previous one. Card d1 sits 10 px inside the column it is in.
const THREE_STAGES = ["s1", "s2", "s3"].map((id) => stage(id, `Tahap ${id}`));
type Board = {
  ids: string[];
  // Droppable rect of each stage, in board order.
  rects: { left: number; top: number; bottom: number }[];
};
const SINGLE_ROW: Board = {
  ids: THREE_STAGES.map((s) => s.id),
  rects: THREE_STAGES.map((_, i) => ({
    left: 100 + 258 * i,
    top: 200,
    bottom: 440,
  })),
};
// xl breakpoint: eight stages in six columns, the second row 400 px below
// the first.
const WRAPPED: Board = {
  ids: Array.from({ length: 8 }, (_, i) => `s${i + 1}`),
  rects: Array.from({ length: 8 }, (_, i) => {
    const row = Math.floor(i / 6);
    return {
      left: 100 + 258 * (i % 6),
      top: 200 + 400 * row,
      bottom: 440 + 400 * row,
    };
  }),
};

// A stage outside the viewport is not rendered (content-visibility: auto), so
// dnd-kit measures an empty box for it.
const UNMEASURED_SECOND_ROW: Board = {
  ids: WRAPPED.ids,
  rects: WRAPPED.rects.map((rect, i) =>
    i < 6 ? rect : { left: 0, top: 0, bottom: 0 },
  ),
};
// Same board with thirteen stages, scrolled 250 px down: the first row starts
// above the viewport top and the third row is not rendered.
const SCROLLED_UNMEASURED_LAST_ROW: Board = {
  ids: Array.from({ length: 13 }, (_, i) => `s${i + 1}`),
  rects: Array.from({ length: 13 }, (_, i) => {
    const row = Math.floor(i / 6);
    return {
      left: 100 + 258 * (i % 6),
      top: row === 2 ? 0 : -50 + 400 * row,
      bottom: row === 2 ? 0 : 190 + 400 * row,
    };
  }),
};

function press(code: string, stageId: string, board: Board = SINGLE_ROW) {
  const index = board.ids.indexOf(stageId);
  const event = { code, preventDefault: vi.fn() } as unknown as KeyboardEvent;
  const coordinates = stageJumpCoordinateGetter(board.ids)(event, {
    active: "d1",
    currentCoordinates: {
      x: board.rects[index].left + 10,
      y: board.rects[index].top + 10,
    },
    context: {
      over: { id: stageId },
      droppableRects: new Map(board.ids.map((id, i) => [id, board.rects[i]])),
    } as unknown as SensorContext,
  });
  return { coordinates, event };
}
describe("keyboard stage jump", () => {
  it.each([
    ["ArrowRight", "s1", { x: 368, y: 210 }],
    ["ArrowDown", "s1", { x: 368, y: 210 }],
    ["ArrowLeft", "s2", { x: 110, y: 210 }],
    ["ArrowUp", "s2", { x: 110, y: 210 }],
  ])(
    "%s moves the card in %s onto the neighbouring stage column",
    (code, stageId, expected) => {
      expect(press(code, stageId).coordinates).toEqual(expected);
    },
  );

  it.each([
    ["ArrowLeft", "s1"],
    ["ArrowUp", "s1"],
    ["ArrowRight", "s3"],
    ["ArrowDown", "s3"],
  ])("%s on the edge column %s keeps the card where it is", (code, stageId) => {
    const { coordinates, event } = press(code, stageId);
    expect(coordinates).toBeUndefined();
    // Arrows are still prevented: the page must not scroll during a drag.
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it.each([
    ["ArrowDown", "s2", { x: 368, y: 610 }],
    ["ArrowUp", "s8", { x: 368, y: 210 }],
    ["ArrowRight", "s7", { x: 368, y: 610 }],
    ["ArrowLeft", "s8", { x: 110, y: 610 }],
  ])(
    "%s moves the card in %s onto the neighbouring stage on a wrapped board",
    (code, stageId, expected) => {
      expect(press(code, stageId, WRAPPED).coordinates).toEqual(expected);
    },
  );

  it.each([
    ["ArrowRight", "s6"],
    ["ArrowLeft", "s7"],
    ["ArrowDown", "s3"],
    ["ArrowUp", "s5"],
  ])(
    "%s on %s keeps the card where it is when no stage sits in that direction on a wrapped board",
    (code, stageId) => {
      const { coordinates, event } = press(code, stageId, WRAPPED);
      expect(coordinates).toBeUndefined();
      expect(event.preventDefault).toHaveBeenCalled();
    },
  );

  it.each([
    ["ArrowDown", "s2"],
    ["ArrowUp", "s8"],
  ])(
    "%s on %s keeps the card in place when the stage it sits on or moves to is not rendered",
    (code, stageId) => {
      const { coordinates, event } = press(
        code,
        stageId,
        UNMEASURED_SECOND_ROW,
      );
      expect(coordinates).toBeUndefined();
      expect(event.preventDefault).toHaveBeenCalled();
    },
  );

  it("counts only rendered stages as a row when the first row is above the viewport", () => {
    // An empty box is not a stage of the first row: down still means the
    // stage below, and right still stops at the end of the row.
    expect(
      press("ArrowDown", "s2", SCROLLED_UNMEASURED_LAST_ROW).coordinates,
    ).toEqual({ x: 368, y: 360 });
    expect(
      press("ArrowRight", "s6", SCROLLED_UNMEASURED_LAST_ROW).coordinates,
    ).toBeUndefined();
    expect(
      press("ArrowDown", "s7", SCROLLED_UNMEASURED_LAST_ROW).coordinates,
    ).toBeUndefined();
    expect(
      press("ArrowUp", "s8", SCROLLED_UNMEASURED_LAST_ROW).coordinates,
    ).toEqual({ x: 368, y: -40 });
  });
});
