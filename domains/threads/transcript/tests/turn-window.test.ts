import { describe, expect, it } from "vitest";
import {
  OVERSCAN,
  TURN_ESTIMATE,
  WHOLE_TURNS,
  anchorAt,
  createSizes,
  drawnIn,
  frameOf,
  offsetsOf,
  overscanFor,
  sameFrame,
  turnAt,
} from "../src/turn-window.ts";

const keys = (count: number) => Array.from({ length: count }, (_, index) => `t${index + 1}`);
/** Turns of 100px each. */
const even = (count: number) => offsetsOf(keys(count), () => 100, TURN_ESTIMATE);

describe("offsetsOf", () => {
  it("adds up measured sizes, estimating the rest", () => {
    const sizes: Record<string, number> = { t1: 50, t3: 200 };
    expect([...offsetsOf(keys(4), (key) => sizes[key], 80)]).toEqual([0, 50, 130, 330, 410]);
  });
});

describe("turnAt", () => {
  const offsets = even(5);

  it("finds the turn a place falls in, the first above the transcript and the last below it", () => {
    expect(turnAt(offsets, 0)).toBe(0);
    expect(turnAt(offsets, 99)).toBe(0);
    expect(turnAt(offsets, 100)).toBe(1);
    expect(turnAt(offsets, 450)).toBe(4);
    expect(turnAt(offsets, -30)).toBe(0);
    expect(turnAt(offsets, 9_999)).toBe(4);
  });

  it("finds nothing in no turns", () => {
    expect(
      turnAt(
        offsetsOf([], () => undefined, 100),
        0,
      ),
    ).toBe(-1);
  });
});

describe("frameOf", () => {
  it("draws a short thread whole, wherever the view is", () => {
    expect(frameOf(even(WHOLE_TURNS), { top: 900, height: 100 }, 0)).toEqual({ runs: [{ start: 0, end: WHOLE_TURNS, before: 0 }], after: 0 });
    expect(frameOf(even(0), { top: 0, height: 100 }, 0)).toEqual({ runs: [], after: 0 });
  });

  it("draws the turns within the overscan of the view, the rest as space before and after", () => {
    // 100 turns of 100px; the view shows 5000 to 5500, and 200px past each edge: 4800 to 5700.
    expect(frameOf(even(100), { top: 5000, height: 500 }, 200)).toEqual({ runs: [{ start: 48, end: 57, before: 4800 }], after: 4300 });
  });

  it("leaves out a turn that starts where the overscan ends", () => {
    const frame = frameOf(even(100), { top: 5000, height: 500 }, 0);
    expect(frame.runs).toEqual([{ start: 50, end: 55, before: 5000 }]);
  });

  it("draws the last turn for a view past the end, and the first for one above the top", () => {
    expect(frameOf(even(100), { top: 20_000, height: 500 }, 200)).toEqual({ runs: [{ start: 99, end: 100, before: 9900 }], after: 0 });
    expect(frameOf(even(100), { top: -900, height: 500 }, 200).runs).toEqual([{ start: 0, end: 1, before: 0 }]);
  });

  it("keeps pinned turns drawn as runs of their own, merging those that touch the view's", () => {
    const frame = frameOf(even(100), { top: 5000, height: 500 }, 0, [
      { start: 10, end: 11 },
      { start: 55, end: 60 },
      { start: 120, end: 130 },
    ]);
    expect(frame).toEqual({
      runs: [
        { start: 10, end: 11, before: 1000 },
        { start: 50, end: 60, before: 3900 },
      ],
      after: 4000,
    });
    expect(drawnIn(frame, 10)).toBe(true);
    expect(drawnIn(frame, 11)).toBe(false);
    expect(drawnIn(frame, 59)).toBe(true);
  });

  it("adds up, the runs and spaces, to the transcript's height", () => {
    const offsets = offsetsOf(keys(60), (key) => (key.length * 37) % 211, 90);
    const frame = frameOf(offsets, { top: 2000, height: 700 }, overscanFor(700), [{ start: 3, end: 5 }]);
    const drawn = frame.runs.reduce((sum, run) => sum + offsets[run.end]! - offsets[run.start]! + run.before, 0);
    expect(drawn + frame.after).toBeCloseTo(offsets[60]!);
  });
});

describe("overscanFor", () => {
  it("reaches past the view by half its height, and at least OVERSCAN", () => {
    expect(overscanFor(200)).toBe(OVERSCAN);
    expect(overscanFor(2000)).toBe(1000);
  });
});

describe("sameFrame", () => {
  it("compares runs and spaces, to a tenth of a px", () => {
    const a = frameOf(even(100), { top: 5000, height: 500 }, 200);
    expect(sameFrame(a, { runs: a.runs.map((run) => ({ ...run, before: run.before + 0.05 })), after: a.after })).toBe(true);
    expect(sameFrame(a, frameOf(even(100), { top: 5100, height: 500 }, 200))).toBe(false);
    expect(sameFrame(a, { ...a, after: a.after + 1 })).toBe(false);
  });
});

describe("anchorAt", () => {
  it("names a place by the turn it is in and how far into it", () => {
    expect(anchorAt(even(10), keys(10), 250)).toEqual({ key: "t3", offset: 50 });
    expect(anchorAt(even(10), keys(10), -8)).toEqual({ key: "t1", offset: -8 });
    expect(anchorAt(even(0), [], 0)).toBeUndefined();
  });
});

describe("createSizes", () => {
  it("keeps each thread's sizes apart, as turn keys repeat across threads", () => {
    const sizes = createSizes();
    sizes.set("a", "t1", 300);
    sizes.set("b", "t1", 40);
    expect(sizes.get("a", "t1")).toBe(300);
    expect(sizes.get("b", "t1")).toBe(40);
  });

  it("says whether a size changed, by half a px or more", () => {
    const sizes = createSizes();
    expect(sizes.set("a", "t1", 100)).toBe(true);
    expect(sizes.set("a", "t1", 100.3)).toBe(false);
    expect(sizes.set("a", "t1", 101)).toBe(true);
  });

  it("estimates a turn by its thread's average, else every thread's, else TURN_ESTIMATE", () => {
    const sizes = createSizes();
    expect(sizes.estimate("a")).toBe(TURN_ESTIMATE);
    sizes.set("a", "t1", 100);
    sizes.set("a", "t2", 300);
    sizes.set("a", "t2", 200);
    expect(sizes.estimate("a")).toBe(150);
    sizes.set("b", "t1", 600);
    expect(sizes.estimate("b")).toBe(600);
    expect(sizes.estimate("c")).toBe(300);
    expect(sizes.estimate(undefined)).toBe(300);
  });

  it("forgets the thread measured least lately past its limit, and its share of the average", () => {
    const sizes = createSizes(2);
    sizes.set("a", "t1", 100);
    sizes.set("b", "t1", 200);
    sizes.set("a", "t2", 100);
    sizes.set("c", "t1", 600);
    expect(sizes.get("b", "t1")).toBeUndefined();
    expect(sizes.get("a", "t1")).toBe(100);
    expect(sizes.estimate(undefined)).toBe(800 / 3);
  });

  it("leaves a running turn out of the estimate, so the space of the turns not drawn stays as it streams", () => {
    const sizes = createSizes();
    const keys = Array.from({ length: 1000 }, (_, index) => `t${index}`);
    // Opened at the bottom: the last ten turns drawn and measured, the last still running.
    for (const key of keys.slice(-10, -1)) sizes.set("s", key, 600);
    sizes.set("s", "t999", 600, false);
    const spaceAbove = () => {
      const offsets = offsetsOf(keys, (key) => sizes.get("s", key), sizes.estimate("s"));
      return frameOf(offsets, { top: offsets[1000]! - 800, height: 800 }, 400).runs[0]!.before;
    };
    const before = spaceAbove();
    // A frame of streaming: the running turn grows by 30px, and is measured again.
    expect(sizes.set("s", "t999", 630, false)).toBe(true);
    expect(spaceAbove()).toBe(before);
    // Ended, it counts, and says so though its size is the same.
    expect(sizes.set("s", "t999", 630)).toBe(true);
    expect(sizes.estimate("s")).toBe((9 * 600 + 630) / 10);
  });
});
