import { act, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Papan deal: total nilai per tahap dan letak fokus setelah kartu dipindah.
 * dnd-kit diganti tiruan yang hanya menyerahkan event drag ke komponen, dan
 * server action diganti spy.
 */
type DragEnd = (event: {
  active: { id: string };
  over: { id: string };
}) => void;
type Speak = (event: {
  active: { id: string };
  over?: { id: string };
}) => string | undefined;
const dnd = vi.hoisted(() => ({
  handlers: null as null | { onDragEnd: DragEnd },
  accessibility: null as null | { announcements: Record<string, Speak> },
}));

vi.mock("@dnd-kit/core", async () => {
  const { createElement } = await import("react");
  return {
    DndContext: (props: {
      children: unknown;
      onDragEnd: DragEnd;
      accessibility?: unknown;
    }) => {
      dnd.handlers = props;
      dnd.accessibility = props.accessibility as never;
      return createElement("div", null, props.children as never);
    },
    DragOverlay: () => null,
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

  it("tells screen readers the deal title and the stage name, never internal ids", () => {
    render(<DealBoard stages={STAGES} deals={[deal("d1", "s1", 1_000_000)]} />);
    const say = dnd.accessibility!.announcements;

    expect(say.onDragStart({ active: { id: "d1" } })).toBe(
      "Deal Ekspansi d1 diangkat.",
    );
    expect(say.onDragOver({ active: { id: "d1" }, over: { id: "s2" } })).toBe(
      "Di atas tahap Negosiasi.",
    );
    expect(say.onDragEnd({ active: { id: "d1" }, over: { id: "s2" } })).toBe(
      "Deal Ekspansi d1 diletakkan di tahap Negosiasi.",
    );
    expect(say.onDragCancel({ active: { id: "d1" } })).toBe(
      "Pemindahan deal Ekspansi d1 dibatalkan.",
    );
  });
});
