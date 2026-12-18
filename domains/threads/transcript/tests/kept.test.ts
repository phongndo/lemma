import { describe, expect, it } from "vitest";
import { keptByThread } from "../src/kept.ts";

describe("keptByThread", () => {
  it("keeps values by thread and key", () => {
    const kept = keptByThread<boolean>(4);
    kept.set("a", "t1", true);
    kept.set("b", "t1", false);
    expect(kept.get("a", "t1")).toBe(true);
    expect(kept.get("b", "t1")).toBe(false);
    expect(kept.get("c", "t1")).toBeUndefined();
  });

  it("forgets the thread set least lately once more threads have values", () => {
    const kept = keptByThread<number>(2);
    kept.set("a", "k", 1);
    kept.set("b", "k", 2);
    kept.set("a", "j", 3);
    kept.set("c", "k", 4);
    expect(kept.get("b", "k")).toBeUndefined();
    expect(kept.get("a", "k")).toBe(1);
    expect(kept.size()).toEqual({ threads: 2, values: 3 });
  });

  it("counts a thread read, as one visited and drawn, as used lately", () => {
    const kept = keptByThread<number>(2);
    kept.set("a", "k", 1);
    kept.set("b", "k", 2);
    // Thread a is visited again: its choices are read as it draws, and none changes.
    expect(kept.get("a", "k")).toBe(1);
    kept.set("c", "k", 3);
    expect(kept.get("a", "k")).toBe(1);
    expect(kept.get("b", "k")).toBeUndefined();
  });

  it("keeps a thread's latest values up to its limit", () => {
    const kept = keptByThread<number>(2, 2);
    kept.set("a", "k1", 1);
    kept.set("a", "k2", 2);
    kept.set("a", "k1", 3);
    kept.set("a", "k3", 4);
    expect(kept.get("a", "k2")).toBeUndefined();
    expect(kept.get("a", "k1")).toBe(3);
    expect(kept.size()).toEqual({ threads: 1, values: 2 });
  });
});
