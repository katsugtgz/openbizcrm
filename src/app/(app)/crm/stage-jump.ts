import type {
  KeyboardCoordinateGetter,
  SensorContext,
} from "@dnd-kit/core";

/** Arrow keys: right/down = next stage, left/up = previous stage. */
const ARROW_STEP: Record<string, 1 | -1> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/** A stage dnd-kit could measure. An empty box is a stage that is not rendered. */
function measured(
  rect: { top: number; bottom: number } | undefined,
): rect is { top: number; bottom: number } {
  return !!rect && rect.bottom > rect.top;
}

/**
 * Stages in the first rendered row of the board. From the xl breakpoint the
 * grid wraps the stages over several rows, and only the rendered rects know
 * the row length: stages sharing the vertical range of the first measured
 * stage sit in one row. A stage outside the viewport is not rendered
 * (content-visibility: auto) and has an empty box, which is no stage of any
 * row.
 */
function stagesPerRow(
  stageIds: string[],
  rects: SensorContext["droppableRects"],
): number {
  const first = stageIds.map((id) => rects.get(id)).find(measured);
  // Without a usable measurement, assume the stages sit in one row.
  if (!first) return stageIds.length;
  return stageIds.filter((id) => {
    const rect = rects.get(id);
    return measured(rect) && rect.top < first.bottom && first.top < rect.bottom;
  }).length;
}

/**
 * dnd-kit keyboard movement: one arrow press jumps the card to the
 * neighboring stage column (same order as the columns on the board), not
 * the default 25 px shift. Matches the screen reader instruction
 * "panah untuk pindah tahap". The card keeps its position inside the
 * column; at an edge stage the card stays put.
 *
 * On a board wrapped over several rows, up and down go to the stage in the
 * same column of the adjacent row, and left and right never leave the
 * current row.
 */
export function stageJumpCoordinateGetter(
  stageIds: string[],
): KeyboardCoordinateGetter {
  return (event, { context, currentCoordinates }) => {
    const step = ARROW_STEP[event.code];
    if (!step) return undefined;
    // Arrow keys are handled here: the page must not scroll as well.
    event.preventDefault();
    const current = stageIds.indexOf(String(context.over?.id));
    const perRow = stagesPerRow(stageIds, context.droppableRects);
    const vertical = event.code === "ArrowDown" || event.code === "ArrowUp";
    const wrapped = perRow < stageIds.length;
    const target = current + step * (wrapped && vertical ? perRow : 1);
    if (
      current < 0 ||
      target < 0 ||
      target >= stageIds.length ||
      (wrapped &&
        !vertical &&
        Math.floor(target / perRow) !== Math.floor(current / perRow))
    ) {
      return undefined;
    }
    const currentRect = context.droppableRects.get(stageIds[current]);
    const targetRect = context.droppableRects.get(stageIds[target]);
    // A stage that is not rendered would take the card to an empty box, so
    // the card stays where it is.
    if (!measured(currentRect) || !measured(targetRect)) return undefined;
    return {
      x: currentCoordinates.x + targetRect.left - currentRect.left,
      y: currentCoordinates.y + targetRect.top - currentRect.top,
    };
  };
}
