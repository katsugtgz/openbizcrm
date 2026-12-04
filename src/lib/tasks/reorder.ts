import { ValidationError } from "@/lib/safe-redirect-error";

/**
 * Pure reorder logic for project Kanban board. Does not touch DB.
 */

export interface ReorderItem {
  id: string;
  position: number;
}

export interface BoardReorderInput<S extends string = string> {
  taskId: string;
  fromStatus: S;
  toStatus: S;
  toIndex: number;
  sourceColumn: ReorderItem[];
  targetColumn?: ReorderItem[];
}

export interface BoardReorderPlan<S extends string = string> {
  /** Non-null only for cross-column moves: updates moved task status + position. */
  statusUpdate: { id: string; status: S; position: number } | null;
  /** Position updates (0..n-1) for remaining items whose position changed. */
  positionUpdates: { id: string; position: number }[];
}

function renumberChanges(
  items: ReorderItem[],
): { id: string; position: number }[] {
  const updates: { id: string; position: number }[] = [];
  items.forEach((it, index) => {
    if (it.position !== index) {
      updates.push({ id: it.id, position: index });
    }
  });
  return updates;
}

/**
 * Plan position & status updates for same-column or cross-column Kanban moves.
 * Preserves relative order of unaffected items and heals any position gaps.
 */
export function planBoardReorder<S extends string = string>(
  input: BoardReorderInput<S>,
): BoardReorderPlan<S> {
  const { taskId, fromStatus, toStatus, toIndex, sourceColumn, targetColumn } =
    input;
  const moving = sourceColumn.find((it) => it.id === taskId);
  if (!moving) {
    throw new ValidationError("Item tidak ada dalam daftar reorder.");
  }
  if (!Number.isInteger(toIndex) || toIndex < 0) {
    throw new ValidationError("Posisi tujuan tidak valid.");
  }

  const sourceRest = sourceColumn.filter((it) => it.id !== taskId);

  if (fromStatus === toStatus) {
    const idx = Math.min(toIndex, sourceRest.length);
    const ordered = [
      ...sourceRest.slice(0, idx),
      moving,
      ...sourceRest.slice(idx),
    ];
    return {
      statusUpdate: null,
      positionUpdates: renumberChanges(ordered),
    };
  }

  const sourceUpdates = renumberChanges(sourceRest);
  const targetRest = (targetColumn ?? []).filter((it) => it.id !== taskId);
  const targetPos = Math.min(toIndex, targetRest.length);
  const orderedTarget = [
    ...targetRest.slice(0, targetPos),
    { id: taskId, position: targetPos },
    ...targetRest.slice(targetPos),
  ];
  const targetUpdates = renumberChanges(orderedTarget);

  return {
    statusUpdate: { id: taskId, status: toStatus, position: targetPos },
    positionUpdates: [...sourceUpdates, ...targetUpdates],
  };
}
