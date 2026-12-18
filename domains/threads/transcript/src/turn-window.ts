/*
 * Which turns a long transcript draws: those near the view, while the rest stand in as space of their size, as
 * measured when each was last drawn, or estimated. Pure, so the chat view only measures and scrolls.
 */

/** A thread of this many turns or fewer is drawn whole: windowing it would save little. */
export const WHOLE_TURNS = 16;
/** The size of a turn not yet measured, while no turn has been (px). Small rather than large: an estimate too large draws too few turns to fill the view. */
export const TURN_ESTIMATE = 120;
/** How far past each edge of the view turns are drawn, at least (px), and as a share of the view's height. */
export const OVERSCAN = 400;
export const OVERSCAN_SHARE = 0.5;
/** How many threads' sizes are kept, the latest visited. */
export const SIZED_THREADS = 16;

/** How far past the view's edges turns are drawn, for a view `height` tall. */
export const overscanFor = (height: number): number => Math.max(OVERSCAN, height * OVERSCAN_SHARE);

/**
 * Where each turn starts, in px from the transcript's top, and at the end where the last one ends: `length + 1`
 * values. A turn's size is what `sizeOf` says it measured, else `estimate`.
 */
export function offsetsOf(keys: readonly string[], sizeOf: (key: string) => number | undefined, estimate: number): Float64Array {
  const offsets = new Float64Array(keys.length + 1);
  for (let index = 0; index < keys.length; index++) offsets[index + 1] = offsets[index]! + (sizeOf(keys[index]!) ?? estimate);
  return offsets;
}

/** The turn at `y`: the last that starts at or above it, the first above the transcript, the last below it; -1 with no turns. */
export function turnAt(offsets: Float64Array, y: number): number {
  const count = offsets.length - 1;
  if (count <= 0) return -1;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (offsets[middle]! <= y) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** A run of turns drawn side by side, `start` to `end` (not included), and the space before it: the turns left out between it and the run before. */
export interface Run {
  readonly start: number;
  readonly end: number;
  readonly before: number;
}

/** What the transcript draws: runs of turns, in order and apart, and the space after the last (the turns left out after it). */
export interface Frame {
  readonly runs: readonly Run[];
  readonly after: number;
}

export interface View {
  /** Where the view's top is, in px from the transcript's top. */
  readonly top: number;
  readonly height: number;
}

/** Turns `start` to `end` (not included). */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/**
 * The turns drawn for `view`: every turn of a short thread (`WHOLE_TURNS`); else those that reach within `overscan` of
 * the view, at least one, and those `pinned` (the turn holding the focus, the turns a selection spans), each run of them
 * with the space of the turns left out before it.
 */
export function frameOf(offsets: Float64Array, view: View, overscan: number, pinned: readonly Span[] = []): Frame {
  const count = offsets.length - 1;
  if (count <= 0) return { runs: [], after: 0 };
  if (count <= WHOLE_TURNS) return { runs: [{ start: 0, end: count, before: 0 }], after: 0 };
  // The view clamped to the transcript, so a view past its end still draws its last turns.
  const top = Math.min(Math.max(0, view.top - overscan), offsets[count]!);
  const bottom = Math.max(top, view.top + view.height + overscan);
  const start = turnAt(offsets, top);
  // The last turn that starts above the bottom: a turn starting exactly there is out of reach.
  let end = turnAt(offsets, bottom) + 1;
  if (end > start + 1 && offsets[end - 1]! >= bottom) end--;
  const spans: { start: number; end: number }[] = [{ start, end }];
  for (const span of pinned) {
    const from = Math.max(0, span.start);
    const to = Math.min(count, span.end);
    if (from < to) spans.push({ start: from, end: to });
  }
  spans.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last !== undefined && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  let previous = 0;
  const runs = merged.map((span): Run => {
    const run = { start: span.start, end: span.end, before: offsets[span.start]! - offsets[previous]! };
    previous = span.end;
    return run;
  });
  return { runs, after: offsets[count]! - offsets[previous]! };
}

/** Whether two frames draw the same: the same runs, and the same space around them (to a tenth of a px). */
export const sameFrame = (a: Frame, b: Frame): boolean =>
  a.runs.length === b.runs.length &&
  Math.abs(a.after - b.after) < 0.1 &&
  a.runs.every((run, index) => {
    const other = b.runs[index]!;
    return run.start === other.start && run.end === other.end && Math.abs(run.before - other.before) < 0.1;
  });

/** Whether `index` is among the turns `frame` draws. */
export const drawnIn = (frame: Frame, index: number): boolean => frame.runs.some((run) => index >= run.start && index < run.end);

/** A place in the transcript by the turn it is in: `offset` px below the start of turn `key` (above it when negative). */
export interface Anchor {
  readonly key: string;
  readonly offset: number;
}

/** The place `y` (px from the transcript's top) as an anchor in the turn there; undefined with no turns. */
export function anchorAt(offsets: Float64Array, keys: readonly string[], y: number): Anchor | undefined {
  const index = turnAt(offsets, y);
  return index < 0 ? undefined : { key: keys[index]!, offset: y - offsets[index]! };
}

/**
 * The sizes of the turns of the threads visited lately (`SIZED_THREADS`), as last measured, by thread and turn key:
 * a turn's key is its thread's own. A turn not measured is estimated: its thread's average, else every thread's, else
 * `TURN_ESTIMATE`. The average leaves out a turn still running, whose size moves with every frame it streams: with it,
 * the space of every turn not measured would move too.
 */
export function createSizes(threads = SIZED_THREADS) {
  interface Thread {
    readonly sizes: Map<string, number>;
    /** The turns measured that the average leaves out. */
    readonly running: Set<string>;
    /** The sum and count of the sizes the average takes. */
    sum: number;
    count: number;
  }
  const byThread = new Map<string, Thread>();
  let sum = 0;
  let count = 0;
  const threadOf = (thread: string): Thread => {
    let found = byThread.get(thread);
    if (found !== undefined) {
      // The latest visited goes last, so the first is the one to forget.
      byThread.delete(thread);
      byThread.set(thread, found);
      return found;
    }
    found = { sizes: new Map(), running: new Set(), sum: 0, count: 0 };
    byThread.set(thread, found);
    if (byThread.size > threads) {
      const [oldest, forgotten] = byThread.entries().next().value!;
      byThread.delete(oldest);
      sum -= forgotten.sum;
      count -= forgotten.count;
    }
    return found;
  };
  const take = (found: Thread, size: number, by: 1 | -1) => {
    found.sum += by * size;
    found.count += by;
    sum += by * size;
    count += by;
  };
  return {
    get: (thread: string, key: string): number | undefined => byThread.get(thread)?.sizes.get(key),
    /**
     * Records a turn's size; whether it changed (by half a px or more), or whether the average takes it now and did
     * not before, or the other way. `averaged`: whether the average takes it, false for a turn still running.
     */
    set: (thread: string, key: string, size: number, averaged = true): boolean => {
      const found = threadOf(thread);
      const before = found.sizes.get(key);
      const was = before !== undefined && !found.running.has(key);
      if (before !== undefined && Math.abs(before - size) < 0.5 && was === averaged) return false;
      found.sizes.set(key, size);
      if (was) take(found, before, -1);
      if (averaged) {
        take(found, size, 1);
        found.running.delete(key);
      } else found.running.add(key);
      return true;
    },
    estimate: (thread: string | undefined): number => {
      const found = thread === undefined ? undefined : byThread.get(thread);
      if (found !== undefined && found.count > 0) return found.sum / found.count;
      return count > 0 ? sum / count : TURN_ESTIMATE;
    },
  };
}

export type Sizes = ReturnType<typeof createSizes>;
