import { describe, expect, it } from "vitest";
import type { Toast } from "@lemma/web";
import { createLifetimes, SHOWS_FOR } from "../src/lifetimes.ts";

/** Timers the test runs by hand: `elapse` runs those due. */
const clock = () => {
  let now = 0;
  const timers = new Set<{ at: number; run: () => void }>();
  return {
    after: (ms: number, run: () => void) => {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    elapse: (ms: number) => {
      now += ms;
      for (const timer of timers) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.run();
      }
    },
    pending: () => timers.size,
  };
};

const toast = (id: number, extra: Partial<Toast> = {}): Toast => ({ id, level: "info", message: `message ${id}`, ...extra });

const setup = () => {
  const time = clock();
  const dismissed: number[] = [];
  const lifetimes = createLifetimes(time.after, (id) => void dismissed.push(id));
  return { time, dismissed, lifetimes };
};

describe("toast lifetimes", () => {
  it("dismisses a message when its time is up, counted again from the start once it is let go", () => {
    const { time, dismissed, lifetimes } = setup();
    const one = toast(1);
    lifetimes.sync([one], [one]);
    time.elapse(SHOWS_FOR.info - 1);
    lifetimes.hold(one, true);
    time.elapse(SHOWS_FOR.info * 2);
    expect(dismissed).toEqual([]);
    lifetimes.hold(one, false);
    time.elapse(SHOWS_FOR.info - 1);
    expect(dismissed).toEqual([]);
    time.elapse(1);
    expect(dismissed).toEqual([1]);
  });

  it("keeps a message with links until it is dismissed, held or not", () => {
    const { time, dismissed, lifetimes } = setup();
    const linked = toast(1, { links: [{ url: "https://example.com" }] });
    lifetimes.sync([linked], [linked]);
    lifetimes.hold(linked, true);
    lifetimes.hold(linked, false);
    time.elapse(SHOWS_FOR.error * 10);
    expect(dismissed).toEqual([]);
    expect(time.pending()).toBe(0);
  });

  it("lets go of a held message a view claims, as its element leaves with no pointerleave", () => {
    const { time, dismissed, lifetimes } = setup();
    const one = toast(1);
    lifetimes.sync([one], [one]);
    lifetimes.hold(one, true);
    // Claimed: still a message, no longer drawn in the corner.
    lifetimes.sync([one], []);
    time.elapse(SHOWS_FOR.info);
    expect(dismissed).toEqual([1]);
  });

  it("drops the timer of a message gone, and a hold heard before its first sync", () => {
    const { time, dismissed, lifetimes } = setup();
    const one = toast(1);
    const two = toast(2, { level: "error" });
    lifetimes.hold(two, true);
    lifetimes.sync([one, two], [one, two]);
    expect(time.pending()).toBe(1);
    // Dismissed by hand before its time.
    lifetimes.sync([two], [two]);
    expect(time.pending()).toBe(0);
    time.elapse(SHOWS_FOR.error * 2);
    expect(dismissed).toEqual([]);
    lifetimes.hold(two, false);
    time.elapse(SHOWS_FOR.error);
    expect(dismissed).toEqual([2]);
  });
});
