import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/safe-redirect-error";
import { planBoardReorder } from "./reorder";

const mk = (id: string, position: number) => ({ id, position });

describe("planBoardReorder", () => {
  describe("same-column moves", () => {
    it("moves item within column and renumbers 0..n-1", () => {
      const plan = planBoardReorder({
        taskId: "a",
        fromStatus: "todo",
        toStatus: "todo",
        toIndex: 2,
        sourceColumn: [mk("a", 0), mk("b", 1), mk("c", 2)],
      });
      expect(plan).toEqual({
        statusUpdate: null,
        positionUpdates: [
          { id: "b", position: 0 },
          { id: "c", position: 1 },
          { id: "a", position: 2 },
        ],
      });
    });

    it("preserves unaffected items relative order", () => {
      const plan = planBoardReorder({
        taskId: "d",
        fromStatus: "todo",
        toStatus: "todo",
        toIndex: 1,
        sourceColumn: [mk("a", 0), mk("b", 1), mk("c", 2), mk("d", 3)],
      });
      expect(plan).toEqual({
        statusUpdate: null,
        positionUpdates: [
          { id: "d", position: 1 },
          { id: "b", position: 2 },
          { id: "c", position: 3 },
        ],
      });
    });

    it("produces empty updates when item is already at target position", () => {
      const plan = planBoardReorder({
        taskId: "a",
        fromStatus: "todo",
        toStatus: "todo",
        toIndex: 0,
        sourceColumn: [mk("a", 0), mk("b", 1)],
      });
      expect(plan).toEqual({ statusUpdate: null, positionUpdates: [] });
    });

    it("clamps oversized target index to end of column", () => {
      const plan = planBoardReorder({
        taskId: "a",
        fromStatus: "todo",
        toStatus: "todo",
        toIndex: 99,
        sourceColumn: [mk("a", 0), mk("b", 1), mk("c", 2)],
      });
      expect(plan).toEqual({
        statusUpdate: null,
        positionUpdates: [
          { id: "b", position: 0 },
          { id: "c", position: 1 },
          { id: "a", position: 2 },
        ],
      });
    });
  });

  describe("cross-column moves", () => {
    it("moves item into an empty target column and heals source gaps", () => {
      const plan = planBoardReorder({
        taskId: "a",
        fromStatus: "todo",
        toStatus: "in_progress",
        toIndex: 0,
        sourceColumn: [mk("a", 0), mk("b", 2), mk("c", 5)],
        targetColumn: [],
      });
      expect(plan).toEqual({
        statusUpdate: { id: "a", status: "in_progress", position: 0 },
        positionUpdates: [
          { id: "b", position: 0 },
          { id: "c", position: 1 },
        ],
      });
    });

    it("inserts into the middle of target column without duplicating moved task in positionUpdates", () => {
      const plan = planBoardReorder({
        taskId: "a",
        fromStatus: "todo",
        toStatus: "in_progress",
        toIndex: 1,
        sourceColumn: [mk("a", 0), mk("b", 1)],
        targetColumn: [mk("x", 0), mk("y", 1), mk("z", 2)],
      });
      expect(plan).toEqual({
        statusUpdate: { id: "a", status: "in_progress", position: 1 },
        positionUpdates: [
          { id: "b", position: 0 },
          { id: "y", position: 2 },
          { id: "z", position: 3 },
        ],
      });
      expect(plan.positionUpdates.some((u) => u.id === "a")).toBe(false);
    });

    it("clamps target index to end of target column and heals target gaps", () => {
      const plan = planBoardReorder({
        taskId: "a",
        fromStatus: "todo",
        toStatus: "done",
        toIndex: 10,
        sourceColumn: [mk("a", 0)],
        targetColumn: [mk("x", 1), mk("y", 4)],
      });
      expect(plan).toEqual({
        statusUpdate: { id: "a", status: "done", position: 2 },
        positionUpdates: [
          { id: "x", position: 0 },
          { id: "y", position: 1 },
        ],
      });
    });
  });

  describe("validation", () => {
    it("throws ValidationError for missing task or invalid target index", () => {
      const col = [mk("a", 0), mk("b", 1)];
      expect(() =>
        planBoardReorder({
          taskId: "z",
          fromStatus: "todo",
          toStatus: "todo",
          toIndex: 0,
          sourceColumn: col,
        }),
      ).toThrow(ValidationError);

      expect(() =>
        planBoardReorder({
          taskId: "a",
          fromStatus: "todo",
          toStatus: "todo",
          toIndex: -1,
          sourceColumn: col,
        }),
      ).toThrow(ValidationError);

      expect(() =>
        planBoardReorder({
          taskId: "a",
          fromStatus: "todo",
          toStatus: "in_progress",
          toIndex: 1.5,
          sourceColumn: col,
          targetColumn: [],
        }),
      ).toThrow(ValidationError);
    });
  });
});
