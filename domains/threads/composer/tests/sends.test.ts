import { describe, expect, test } from "vitest";
import { holdsThread, homeOf, noSends, placedInto, prepared, sendIn, settled, started, Target, targetThread, waitFor } from "../src/sends.ts";
import type { Target as TargetType } from "../src/sends.ts";

const going = (key: string, target: TargetType, requestId: string) => ({
  key,
  target,
  prompt: { text: key, images: [], requestId },
  whenBusy: "steer" as const,
  turn: undefined,
});

describe("sends", () => {
  test("one at a time in each draft: a second started in it is not one", () => {
    const one = started(noSends, going("a", Target.Thread("a"), "r1"), false);
    expect(started(one, going("a", Target.Thread("a"), "r2"), false)).toBe(one);
    const two = started(one, going("b", Target.Thread("b"), "r3"), false);
    expect([...two.keys()]).toEqual(["a", "b"]);
  });

  test("prepare, place, and settle by request id; a late answer for one gone changes nothing", () => {
    let sends = started(noSends, going("A", Target.NewThread("A"), "r1"), true);
    expect(sends.get("A")?._tag).toBe("Preparing");
    // Not placing yet: told nothing of where it goes.
    expect(placedInto(sends, "r1", "A")).toBe(sends);
    expect(prepared(sends, "other")).toBe(sends);
    sends = prepared(sends, "r1");
    expect(sends.get("A")?._tag).toBe("Placing");
    expect(prepared(sends, "r1")).toBe(sends);
    sends = placedInto(sends, "r1", "A");
    const done = settled(sends, "r1");
    expect(done.send).toMatchObject({ _tag: "Placing", key: "A", into: "A" });
    expect(done.sends.size).toBe(0);
    expect(settled(done.sends, "r1")).toEqual({ sends: done.sends, send: undefined });
    expect(placedInto(done.sends, "r1", "B")).toBe(done.sends);
  });

  test("a send is under way in its draft, and in the thread it goes into", () => {
    const sends = placedInto(started(noSends, going("", Target.NewThread(""), "r1"), false), "r1", "N");
    expect(sendIn(sends, "")?.prompt.requestId).toBe("r1");
    expect(sendIn(sends, "N")?.prompt.requestId).toBe("r1");
    expect(sendIn(sends, "other")).toBeUndefined();
  });

  test("keeps the thread it was written in, sent from, and going into, never the new-thread page", () => {
    const background = started(noSends, going("t1", Target.Background("t1"), "r1"), false);
    expect(holdsThread(background, "t1")).toBe(true);
    const made = placedInto(started(noSends, going("", Target.NewThread(""), "r2"), false), "r2", "N");
    expect(holdsThread(made, "N")).toBe(true);
    expect(holdsThread(made, "")).toBe(false);
    expect(holdsThread(made, "other")).toBe(false);
  });

  test("a refused prompt's home: the thread it went into, else its draft's; the thread it was sent from for one in the background", () => {
    const thread = started(noSends, going("t1", Target.Thread("t1"), "r1"), false).get("t1")!;
    expect(homeOf(thread)).toBe("t1");
    const preparing = started(noSends, going("A", Target.NewThread("A"), "r2"), true).get("A")!;
    expect(homeOf(preparing)).toBe("A");
    const made = placedInto(started(noSends, going("", Target.NewThread(""), "r3"), false), "r3", "N").get("")!;
    expect(homeOf(made)).toBe("N");
    const background = placedInto(started(noSends, going("t1", Target.Background("t1"), "r4"), false), "r4", "bg").get("t1")!;
    expect(homeOf(background)).toBe("t1");
  });

  test("a send asked for meanwhile waits on the one under way in its thread, the latest asked", () => {
    const sends = placedInto(started(noSends, going("", Target.NewThread(""), "r1"), false), "r1", "N");
    const request = { key: "N", target: Target.Thread("N"), whenBusy: "steer" as const, prepare: false };
    const first = waitFor(sends, { ...request, prompt: { text: "two", images: [] } });
    const second = waitFor(first, { ...request, prompt: { text: "three", images: [] } });
    expect(second.get("")?.waiting?.prompt.text).toBe("three");
    expect(waitFor(noSends, { ...request, prompt: { text: "two", images: [] } })).toBe(noSends);
  });

  test("the thread a target names", () => {
    expect([Target.Thread("a"), Target.NewThread(""), Target.Background("b")].map(targetThread)).toEqual(["a", "", "b"]);
  });
});
