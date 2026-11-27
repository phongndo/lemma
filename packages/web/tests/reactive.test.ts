import { describe, expect, test } from "vitest";
import { batch, computed, effect, get, memo, onCleanup, peek, root, set, signal, state, watch } from "../src/reactive.ts";

describe("reactive", () => {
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
