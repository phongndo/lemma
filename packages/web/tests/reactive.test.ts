import { describe, expect, test, vi } from "vitest";
import {
  abortSignal,
  batch,
  computed,
  currentOwner,
  effect,
  get,
  memo,
  onCleanup,
  onMount,
  peek,
  registry,
  root,
  set,
  signal,
  signalOf,
  state,
  stateOf,
  watch,
} from "../src/reactive.ts";

describe("reactive", () => {
  test("a state of an owner's keeps its value while unread, and the owner ending lets the registry drop it", async () => {
    const nodes = () => registry.getNodes().size;
    const before = nodes();
    const made: ReturnType<typeof state<number>>[] = [];
    root((dispose) => {
      const owner = currentOwner()!;
      for (let n = 0; n < 1_000; n++) made.push(stateOf(owner, n));
      set(made[7]!, 70);
      expect(peek(made[7]!)).toBe(70);
      expect(nodes()).toBe(before + 1_000);
      dispose();
    });
    // The registry removes a node a task after its last reader goes.
    await vi.waitFor(() => expect(nodes()).toBe(before));
  });

  test("a state of an owner's takes an equality, and a signal of one reads and sets it", async () => {
    const nodes = () => registry.getNodes().size;
    const before = nodes();
    root((dispose) => {
      const owner = currentOwner()!;
      const near = stateOf(owner, 1, { equals: (a, b) => Math.abs(a - b) < 1 });
      const runs: number[] = [];
      effect(() => void runs.push(get(near)));
      set(near, 1.5);
      set(near, 3);
      expect(runs).toEqual([1, 3]);
      const [count, setCount] = signalOf(owner, 0);
      expect(setCount((n) => n + 2)).toBe(2);
      expect(count()).toBe(2);
      dispose();
    });
    await vi.waitFor(() => expect(nodes()).toBe(before));
  });

  test("a plain state is no owner's: made under one, it outlives it", () => {
    let made: ReturnType<typeof state<number>> | undefined;
    root((dispose) => {
      made = state(1);
      set(made, 2);
      dispose();
    });
    expect(peek(made!)).toBe(2);
  });

  test("a state keeps its value, and an equal one is no change", () => {
    const count = state(1);
    set(count, 2);
    expect(peek(count)).toBe(2);
    set(count, (n) => n + 1);
    expect(peek(count)).toBe(3);
  });

  test("an effect runs now and after each change it read, and stops with its owner", () => {
    const count = state(0);
    const seen: number[] = [];
    const cleaned: number[] = [];
    root((dispose) => {
      effect(() => {
        const value = get(count);
        seen.push(value);
        onCleanup(() => cleaned.push(value));
      });
      set(count, 1);
      set(count, 1);
      set(count, 2);
      dispose();
    });
    set(count, 3);
    expect(seen).toEqual([0, 1, 2]);
    expect(cleaned).toEqual([0, 1, 2]);
  });

  test("a root made under an owner that has ended ends at once; one ended early leaves its owner's list", () => {
    const ended: string[] = [];
    root((dispose) => {
      dispose();
      root(() => onCleanup(() => ended.push("late")));
    });
    expect(ended).toEqual(["late"]);
    root(() => {
      for (let n = 0; n < 3; n++) root((end) => end());
      expect(currentOwner()!.cleanups).toEqual([]);
    });
  });

  test("a throw in onMount is its owner's fault", async () => {
    const faults: unknown[] = [];
    root(
      () =>
        onMount(() => {
          throw new Error("mount failed");
        }),
      (error) => faults.push(error),
    );
    await vi.waitFor(() => expect(faults.map(String)).toEqual(["Error: mount failed"]));
  });

  test("a batch tells once", () => {
    const a = state(0);
    const b = state(0);
    const seen: string[] = [];
    root(() => {
      effect(() => void seen.push(`${get(a)},${get(b)}`));
      batch(() => {
        set(a, 1);
        set(b, 1);
      });
    });
    expect(seen).toEqual(["0,0", "1,1"]);
  });

  test("a computed follows what it reads; one that throws is its owner's fault and keeps its last value", () => {
    const count = state(1);
    const faults: unknown[] = [];
    root(
      () => {
        const doubled = computed(() => {
          if (get(count) > 2) throw new Error("too many");
          return get(count) * 2;
        });
        expect(peek(doubled)).toBe(2);
        set(count, 2);
        expect(peek(doubled)).toBe(4);
        set(count, 3);
        expect(peek(doubled)).toBe(4);
      },
      (error) => faults.push(error),
    );
    expect(faults).toHaveLength(1);
  });

  test("an every-set state notifies on an equal value; watch skips its first run with defer", () => {
    const list = state<readonly number[]>([], { equals: false });
    const seen: number[] = [];
    root(() => {
      watch(list, (value) => seen.push(value.length), { defer: true });
      const same = peek(list);
      set(list, same);
      set(list, [1]);
    });
    expect(seen).toEqual([0, 1]);
  });
});

describe("accessors", () => {
  test("a signal and a memo read as functions, tracked where they are called", () => {
    const seen: number[] = [];
    root(() => {
      const [count, setCount] = signal(1);
      const doubled = memo(() => count() * 2);
      effect(() => void seen.push(doubled()));
      setCount(2);
      setCount((n) => n + 1);
    });
    expect(seen).toEqual([2, 4, 6]);
  });
});

describe("abortSignal", () => {
  test("aborts when its owner ends, or before its effect runs again; outside any owner, never", () => {
    const signals: AbortSignal[] = [];
    const [count, setCount] = signal(0);
    const dispose = root((end) => {
      signals.push(abortSignal());
      effect(() => {
        count();
        signals.push(abortSignal());
      });
      return end;
    });
    expect(signals.map((one) => one.aborted)).toEqual([false, false]);
    setCount(1);
    expect(signals.map((one) => one.aborted)).toEqual([false, true, false]);
    dispose();
    expect(signals.map((one) => one.aborted)).toEqual([true, true, true]);
    expect(abortSignal().aborted).toBe(false);
  });
});
