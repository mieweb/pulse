import { clamp, clipIndexAt, type TimelineLayout } from './timeline-geometry';

export type Jump = { direction: -1 | 1; step: 5 | 10 | 'beat' };
export type JumpFeedback = Jump & { y: number; amount: number; at: number };
export const JUMP_WINDOW_MS = 1000;
export const JUMP_FADE_MS = 180;
export const JUMP_STACK_WIDTH = 94;
export const JUMP_ROW_HEIGHT = 48;
export const JUMP_ROWS = ['beat', 10, 5] as const;
export const JUMP_HALF_HEIGHT = (JUMP_ROWS.length * JUMP_ROW_HEIGHT) / 2;

/** Physical left and right stay backward and forward, including when the UI is RTL. */
export function jumpAt(
  x: number,
  y: number,
  width: number,
  previous: JumpFeedback | null,
): Jump | null {
  const direction = x < width / 3 ? -1 : x > (2 * width) / 3 ? 1 : 0;
  if (!direction) return null;
  // All of either side defaults to ten. The other steps exist only in the visible rows.
  const columnX = direction < 0 ? width / 6 : (5 * width) / 6;
  const inColumn = Math.abs(x - columnX) <= JUMP_STACK_WIDTH / 2 + 6;
  const row =
    previous && inColumn ? Math.floor((y - previous.y + JUMP_HALF_HEIGHT) / JUMP_ROW_HEIGHT) : -1;
  return { direction, step: JUMP_ROWS[row] ?? 10 };
}

/** Leave the original fingertip on ten even if the stack has to move away from an edge. */
export function jumpCenter(y: number, top: number, bottom: number) {
  const min = top + JUMP_HALF_HEIGHT;
  const max = bottom - JUMP_HALF_HEIGHT;
  const center = clamp(y, min, max);
  if (Math.abs(center - y) < JUMP_ROW_HEIGHT / 2) return center;
  const offset = JUMP_HALF_HEIGHT + JUMP_ROW_HEIGHT / 2;
  return clamp(y + (center > y ? offset : -offset), min, max);
}

export function jumpTarget({ direction, step }: Jump, ms: number, layout: TimelineLayout) {
  if (step !== 'beat') return clamp(ms + direction * step * 1000, 0, layout.totalMs);
  // Beat starts are in edited time. The snap list would also stop at narration edges.
  const index = ms >= layout.totalMs ? layout.starts.length : clipIndexAt(layout.starts, ms);
  return layout.starts[index + direction] ?? (direction > 0 ? layout.totalMs : 0);
}

export function jumpFeedback(
  jump: Jump,
  distanceMs: number,
  y: number,
  at: number,
  previous: JumpFeedback | null,
): JumpFeedback {
  const continuing =
    previous &&
    at - previous.at < JUMP_WINDOW_MS &&
    previous.direction === jump.direction &&
    (previous.step === 'beat') === (jump.step === 'beat');
  const delta = jump.step === 'beat' ? Number(distanceMs > 0) : distanceMs / 1000;
  const amount = (continuing ? previous.amount : 0) + delta;
  return { ...jump, y, at, amount };
}
