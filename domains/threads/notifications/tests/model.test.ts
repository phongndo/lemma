import { describe, expect, it } from "vitest";
import type { ThreadAttention } from "@lemma/threads";
import {
  DEFAULT_PREFS,
  LOADING,
  arrivals,
  badgeCount,
  countedTitle,
  readPrefs,
  staysUntilOver,
  stillTold,
  tellsBy,
  watched,
  withChannel,
  withNotice,
} from "../src/model.ts";
import type { Notice } from "../src/model.ts";

const at = (state: ThreadAttention["state"], label: string, since: number): ThreadAttention => ({ state, label, since });

describe("readPrefs", () => {
  it("keeps what reads and defaults the rest", () => {
    expect(readPrefs(undefined)).toEqual(DEFAULT_PREFS);
    expect(readPrefs({ channels: { done: ["sound", "bogus", "notice"] }, corner: "top-left" })).toEqual({
      channels: { waiting: DEFAULT_PREFS.channels.waiting, failed: DEFAULT_PREFS.channels.failed, done: ["notice", "sound"] },
      corner: "top-left",
    });
    expect(readPrefs({ channels: "all", corner: "middle" })).toEqual(DEFAULT_PREFS);
  });
});

describe("withChannel", () => {
  it("turns one channel of one state on or off, keeping the channels' order", () => {
    const quiet = withChannel(DEFAULT_PREFS, "waiting", "sound", false);
    expect(tellsBy(quiet, "waiting", "sound")).toBe(false);
    expect(tellsBy(quiet, "failed", "sound")).toBe(true);
    expect(withChannel(quiet, "done", "sound", true).channels.done).toEqual(["notice", "system", "badge", "sound"]);
    expect(withChannel(DEFAULT_PREFS, "done", "notice", true)).toEqual(DEFAULT_PREFS);
  });
});

describe("arrivals", () => {
  const never = () => false;

  it("tells a thread that begins waiting, fails, or finishes, but not one at work", () => {
    const before = new Map([["a", at("working", "Working", 1)]]);
    const after = new Map([
      ["a", at("done", "Done", 5)],
      ["b", at("waiting", "Needs approval", 6)],
      ["c", at("working", "Working", 7)],
    ]);
    expect(arrivals(before, after, never).map((arrival) => [arrival.sessionId, arrival.state])).toEqual([
      ["a", "done"],
      ["b", "waiting"],
    ]);
  });

  it("tells nothing again for what has not changed, but a new question in a thread already waiting", () => {
    const before = new Map([["a", at("waiting", "Needs approval", 1)]]);
    expect(arrivals(before, new Map(before), never)).toEqual([]);
    expect(arrivals(before, new Map([["a", at("waiting", "Needs input", 1)]]), never)).toHaveLength(1);
    expect(arrivals(new Map([["a", at("done", "Done", 1)]]), new Map([["a", at("done", "Done", 2)]]), never)).toHaveLength(1);
  });

  it("keeps quiet what the caller says to", () => {
    const after = new Map([
      ["shown", at("done", "Done", 5)],
      ["agent", at("failed", "Failed", 5)],
      ["other", at("failed", "Failed", 5)],
    ]);
    expect(arrivals(new Map(), after, (id) => id !== "other").map((arrival) => arrival.sessionId)).toEqual(["other"]);
  });
});

describe("badgeCount", () => {
  it("counts what needs the person by the states whose badge is on, an agent only while it waits", () => {
    const attention = new Map([
      ["a", at("waiting", "Needs approval", 1)],
      ["b", at("done", "Done", 1)],
      ["c", at("working", "Working", 1)],
      ["agent-done", at("done", "Done", 1)],
      ["agent-waiting", at("waiting", "Needs input", 1)],
    ]);
    const isAgent = (id: string) => id.startsWith("agent");
    expect(badgeCount(attention, DEFAULT_PREFS, isAgent)).toBe(3);
    expect(badgeCount(attention, withChannel(DEFAULT_PREFS, "done", "badge", false), isAgent)).toBe(2);
  });
});

describe("countedTitle", () => {
  it("puts the count in front of the title, as a browser tab shows it", () => {
    expect(countedTitle("lemma", 2)).toBe("(2) lemma");
    expect(countedTitle("lemma", 0)).toBe("lemma");
  });
});

describe("watched", () => {
  const never = () => false;
  const waitingA = new Map([["a", at("waiting", "Needs approval", 1)]]);

  it("tells nothing until the list has loaded, and takes its first loaded value as what was so before", () => {
    const loading = watched(LOADING, waitingA, false, never);
    expect(loading).toEqual({ watch: LOADING, arrived: [] });
    const loaded = watched(loading.watch, waitingA, true, never);
    expect(loaded).toEqual({ watch: { _tag: "Watching", last: waitingA }, arrived: [] });
    const both = new Map([...waitingA, ["b", at("failed", "Failed", 2)]]);
    expect(watched(loaded.watch, both, true, never)).toEqual({
      watch: { _tag: "Watching", last: both },
      arrived: [{ sessionId: "b", state: "failed", label: "Failed", since: 2 }],
    });
  });
});

describe("notices", () => {
  const thread = (id: number, sessionId: string, state: ThreadAttention["state"] = "waiting"): Notice => ({
    _tag: "Thread",
    id,
    arrival: { sessionId, state: state as "waiting", label: "Needs approval", since: 1 },
  });
  const sample: Notice = { _tag: "Sample", id: 9, state: "waiting", label: "Needs approval", title: "A thread waiting on you", project: "Lemma" };

  it("keep one per thread, the newest at most, and a sample beside them", () => {
    expect(withNotice([thread(1, "a"), sample], thread(2, "a"), 3)).toEqual([sample, thread(2, "a")]);
    expect(withNotice([thread(1, "a"), thread(2, "b")], sample, 2)).toEqual([thread(2, "b"), sample]);
  });

  it("let a thread's go once what it says is over, or its thread shows, and keep a sample whatever the threads do", () => {
    const now = new Map([["a", at("waiting", "Needs approval", 1)]]);
    expect(stillTold([thread(1, "a"), thread(2, "b"), sample], now, undefined)).toEqual([thread(1, "a"), sample]);
    expect(stillTold([thread(1, "a"), sample], now, "a")).toEqual([sample]);
    expect(stillTold([sample], new Map(), "")).toEqual([sample]);
  });

  it("stay until over for a thread waiting only", () => {
    expect(staysUntilOver(thread(1, "a"))).toBe(true);
    expect(staysUntilOver(thread(1, "a", "done"))).toBe(false);
    expect(staysUntilOver(sample)).toBe(false);
  });
});
