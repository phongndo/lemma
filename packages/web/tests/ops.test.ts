import { describe, expect, it } from "vitest";
import { createLoads, createOps, loaded, loadEnded, loadStarted, opEnded, opStarted, settled as shownOf } from "../src/ops.ts";
import type { Load, Op } from "../src/ops.ts";
import { root } from "../src/reactive.ts";

/** A promise and what settles it, for a test to answer a call when it chooses. */
const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
/** Lets the promise chains already started run on: no timer, only the microtasks queued now and those they queue. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

describe("opStarted and opEnded", () => {
  it("clears a target only for the run that holds it", () => {
    let ops: ReadonlyMap<string, Op<boolean>> = new Map();
    ops = opStarted(ops, "a", 1, true);
    ops = opStarted(ops, "a", 2, false);
    // The first run ends while the second holds the target: the second stays, showing its value.
    ops = opEnded(ops, "a", 1);
    expect(ops.get("a")).toEqual({ _tag: "Running", seq: 2, value: false });
    ops = opEnded(ops, "a", 1, { error: "late" });
    expect(ops.get("a")).toEqual({ _tag: "Running", seq: 2, value: false });
    ops = opEnded(ops, "a", 2, { error: "refused" });
    expect(ops.get("a")).toEqual({ _tag: "Failed", seq: 2, value: false, error: "refused" });
  });

  it("keeps each target apart", () => {
    let ops: ReadonlyMap<string, Op<undefined>> = new Map();
    ops = opStarted(ops, "a", 1, undefined);
    ops = opStarted(ops, "b", 2, undefined);
    ops = opEnded(ops, "a", 1);
    expect([...ops.keys()]).toEqual(["b"]);
  });
});

describe("createOps", () => {
  it("runs a target's work one after another, and shows the latest value until the latest run ends", async () => {
    await root(async (dispose) => {
      const ops = createOps<string, boolean>();
      const first = deferred<void>();
      const second = deferred<void>();
      const started: string[] = [];
      const one = ops.run("switch", true, () => (started.push("one"), first.promise));
      const two = ops.run("switch", false, () => (started.push("two"), second.promise));
      await settled();
      // The second waits for the first, and shows its value from now.
      expect(started).toEqual(["one"]);
      expect(ops.of("switch")).toEqual({ _tag: "Running", seq: 2, value: false });
      expect(ops.busy()).toBe(true);
      first.reject(new Error("refused"));
      await expect(one).rejects.toThrow("refused");
      await settled();
      // The first failing leaves the second running, and starts it.
      expect(started).toEqual(["one", "two"]);
      expect(ops.of("switch")).toEqual({ _tag: "Running", seq: 2, value: false });
      second.resolve();
      await two;
      expect(ops.of("switch")).toBeUndefined();
      expect(ops.busy()).toBe(false);
      dispose();
    });
  });

  it("keeps a failure until the target's next run", async () => {
    await root(async (dispose) => {
      const ops = createOps<string>();
      await ops.run("a", undefined, () => Promise.reject(new Error("no"))).catch(() => {});
      expect(ops.of("a")).toMatchObject({ _tag: "Failed", error: new Error("no") });
      expect(ops.busy()).toBe(false);
      const next = ops.run("a", undefined, () => Promise.resolve(1));
      expect(ops.of("a")?._tag).toBe("Running");
      expect(await next).toBe(1);
      expect(ops.of("a")).toBeUndefined();
      dispose();
    });
  });
});

describe("loadStarted and loadEnded", () => {
  it("applies only the latest read of a key, and keeps what the key showed while it reads again", () => {
    let loads: ReadonlyMap<string, Load<string>> = new Map();
    loads = loadStarted(loads, "/a", 1);
    loads = loadEnded(loads, "/a", 1, { value: "a1" });
    loads = loadStarted(loads, "/a", 2);
    expect(loaded(loads.get("/a"))).toBe("a1");
    loads = loadStarted(loads, "/a", 3);
    // An earlier read answering late applies nothing.
    loads = loadEnded(loads, "/a", 2, { value: "a2" });
    expect(loads.get("/a")).toEqual({ _tag: "Loading", seq: 3, last: { _tag: "Loaded", seq: 1, value: "a1" } });
    loads = loadEnded(loads, "/a", 3, { error: "gone" });
    expect(loaded(loads.get("/a"))).toBeUndefined();
    // A failure shows while the key is read again, as a value would.
    loads = loadStarted(loads, "/a", 4);
    expect(shownOf(loads.get("/a"))).toEqual({ _tag: "Failed", seq: 3, error: "gone" });
  });
});

describe("createLoads", () => {
  it("files each answer under the key it was asked for, however late it comes", async () => {
    await root(async (dispose) => {
      const loads = createLoads<string, string>();
      const a = deferred<string>();
      const b = deferred<string>();
      const readA = loads.load("/a", () => a.promise);
      const readB = loads.load("/b", () => b.promise);
      b.resolve("b's");
      await readB;
      a.resolve("a's");
      await readA;
      expect(loads.value("/b")).toBe("b's");
      expect(loads.value("/a")).toBe("a's");
      // A failure is the key's, and is what `load` settles with.
      await expect(loads.load("/b", () => Promise.reject(new Error("no")))).rejects.toThrow("no");
      expect(loads.of("/b")?._tag).toBe("Failed");
      expect(loads.value("/a")).toBe("a's");
      dispose();
    });
  });
});
