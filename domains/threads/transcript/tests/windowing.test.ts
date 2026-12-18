// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { TurnView } from "@lemma/threads";
import { currentOwner, root, signal } from "@lemma/web";
import { offsetsOf } from "../src/turn-window.ts";
import { createTurnWindow } from "../src/windowing.ts";

// Each layout of the turns (`offsetsOf`) is counted: one is a pass over every turn of the thread.
vi.mock("../src/turn-window.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/turn-window.ts")>();
  return { ...real, offsetsOf: vi.fn(real.offsetsOf) };
});

/** The sizes the turns' observer hears, as a browser reports them. */
let heard: ((entries: readonly ResizeObserverEntry[]) => void) | undefined;
vi.stubGlobal(
  "ResizeObserver",
  class {
    constructor(callback: (entries: readonly ResizeObserverEntry[]) => void) {
      heard = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
  document.body.innerHTML = "";
});

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

const turn = (index: number, running = false): TurnView =>
  ({ key: `t${index}`, items: [], ...(running ? {} : { end: { reason: "done" } }) }) as unknown as TurnView;

/** A thread of `count` turns, the last running, with the turns from `drawn` on in the page and measured. */
const start = (count: number, drawn: number) => {
  const turns = Array.from({ length: count }, (_, index) => turn(index, index === count - 1));
  const [list] = signal<readonly TurnView[]>(turns);
  const content = document.createElement("div");
  const transcript = document.createElement("div");
  transcript.className = "transcript";
  transcript.dataset.thread = "s1";
  content.append(transcript);
  document.body.append(content);
  const elements = turns.slice(drawn).map((each) => {
    const element = document.createElement("section");
    element.className = "turn";
    element.dataset.turn = each.key;
    transcript.append(element);
    return element;
  });
  const window = root((dispose) => {
    ends.push(dispose);
    return createTurnWindow({ owner: currentOwner()!, turns: list, thread: () => "s1", stuck: () => true, scroller: () => undefined, content: () => content });
  });
  for (const element of elements) window.measure(element);
  /** The turns' observer hears `element` is `size` tall. */
  const resize = (element: HTMLElement, size: number) => heard!([{ target: element, borderBoxSize: [{ blockSize: size }] } as unknown as ResizeObserverEntry]);
  return { window, elements, resize };
};

describe("the turn window", () => {
  test("lays out the thread again for a turn measured, but not as the running last turn grows", async () => {
    const { window, elements, resize } = start(1000, 990);
    for (const element of elements) resize(element, 600);
    await frame();
    const before = window.frame();
    const laidOut = vi.mocked(offsetsOf).mock.calls.length;
    const last = elements.at(-1)!;
    for (let step = 1; step <= 10; step++) {
      resize(last, 600 + 30 * step);
      await frame();
      expect(window.frame()).toBe(before);
    }
    // Where the thread ends follows the turn all the same: grown past the view, the turns above it are no longer drawn.
    resize(last, 5000);
    await frame();
    expect(window.frame().runs[0]!.start).toBeGreaterThan(before.runs[0]!.start);
    expect(vi.mocked(offsetsOf).mock.calls.length).toBe(laidOut);
    // A finished turn measured again moves the estimate: the thread is laid out again.
    resize(elements[0]!, 700);
    await frame();
    window.frame();
    expect(vi.mocked(offsetsOf).mock.calls.length).toBe(laidOut + 1);
  });

  test("gives up on a turn that is not drawn without dropping a place aimed at since", async () => {
    const { window } = start(40, 30);
    window.aim({ key: "t2", offset: 0 });
    let drawn = false;
    window.whenDrawn("t2", () => (drawn = true));
    // A place saved with the history entry, aimed at while the wait goes on.
    window.aim({ scrollTop: 500 });
    for (let count = 0; count < 12; count++) await frame();
    expect(drawn).toBe(false);
    expect(window.aiming()).toBe(true);
  });
});
