// Odometer wheel maths for NumberTicker (kit.tsx). Pure, so it is unit-tested (tests/ui-odometer.test.ts).
//
// A wheel shows a strip of three runs of 0 to 9 (30 cells). It rests in the middle run (cells 10 to 19), so it
// can roll forward or backward by up to nine digits without leaving the strip, then snaps back to the middle run.
// That way the wheel always turns in the direction the number changed: 9 to 10 rolls the ones wheel on to 0,
// and 10 to 9 rolls it back to 9, never through every digit the long way round.

export const ODO_CELLS = 30;
const RUN = 10;

/** The resting cell for a digit (the middle run). */
export function restCell(digit: number): number {
  return digit + RUN;
}

/** The digit a cell shows. */
export function cellDigit(cell: number): number {
  return ((cell % RUN) + RUN) % RUN;
}

/** Move a cell by whole runs so it sits in the middle run again. The digit shown does not change. */
export function settleCell(cell: number): number {
  return restCell(cellDigit(cell));
}

/**
 * The cell to animate to so the wheel shows `digit`, rolling in the direction of change:
 * forward (dir >= 0) or backward (dir < 0), by 0 to 9 steps. `cell` is the current resting cell (10 to 19).
 */
export function wheelTarget(cell: number, digit: number, dir: number): number {
  const from = cellDigit(cell);
  if (from === digit) return cell;
  const forward = (digit - from + RUN) % RUN;
  return dir < 0 ? cell - (RUN - forward) : cell + forward;
}

/** Which way a number moved: 1 up, -1 down, 0 unchanged. */
export function changeDir(prev: number, next: number): -1 | 0 | 1 {
  return next > prev ? 1 : next < prev ? -1 : 0;
}

/** The strip offset, as a percentage of the strip's own height, that shows a cell in the window. */
export function cellOffsetPct(cell: number): number {
  return -cell * (100 / ODO_CELLS);
}
