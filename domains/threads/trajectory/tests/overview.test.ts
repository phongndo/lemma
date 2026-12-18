// @vitest-environment happy-dom
import type { LedgerRecord, LedgerSpan } from "@lemma/sessions";
import type { ThreadsService } from "@lemma/threads";
import { get, island, set, state } from "@lemma/web";
import type { Island, NotifyService, SlotsService } from "@lemma/web";
import { afterEach, describe, expect, test, vi } from "vitest";
import { timeScale } from "../src/scale.ts";
import { createView } from "../src/state.ts";
import { NO_HOVER, createTimeline, hoverAfter, hoveredSpan } from "../src/timeline.ts";
import type { OverviewProps } from "../src/timeline.ts";

const mounted: Island<unknown>[] = [];
afterEach(() => {
  for (const made of mounted.splice(0)) made.dispose();
  document.body.innerHTML = "";
});

/** A prompt's span, from `start`, ended at `end` or still running. */
const span = (id: string, start: number, end?: number): LedgerSpan =>
  ({
    record: { id, kind: "user", at: start, turn: { turnId: "turn-1" } } as unknown as LedgerRecord,
    lane: 0,
    start,
    ...(end === undefined ? {} : { end }),
    error: false,
  }) as LedgerSpan;
const propsOf = (spans: readonly LedgerSpan[], now = 5000): OverviewProps => ({ ledgerSpans: spans, scale: timeScale(spans, now), now, matches: () => true });

/** The overview of thread `t1`'s spans, drawn; `thread` is the thread shown. */
const draw = (spans: readonly LedgerSpan[]) => {
  const thread = state<string | undefined>("t1");
  const threads = { busy: () => false, activeId: () => get(thread) } as unknown as ThreadsService;
  const shared = createView({
    threads,
    notify: { report: () => {} } as unknown as NotifyService,
    slots: { list: () => [] } as unknown as SlotsService,
    plugin: { action: () => () => {}, listen: () => () => {} },
  });
  const { Overview } = createTimeline(shared);
  const element = document.createElement("div");
  document.body.append(element);
  const made = island<OverviewProps>(Overview, propsOf(spans), element);
  mounted.push(made as Island<unknown>);
  return { element, thread, update: (next: readonly LedgerSpan[]) => made.update(propsOf(next)) };
};

const tip = (element: Element) => element.querySelector(".trj-tip")?.textContent ?? undefined;

describe("the overview's tooltip", () => {
  test("says what the span under the pointer is now: ended once it ends", async () => {
    const { element, update } = draw([span("r1", 1000)]);
    const bar = await vi.waitFor(() => {
      const found = element.querySelector(".trj-span");
      expect(found).not.toBeNull();
      return found!;
    });
    bar.dispatchEvent(new MouseEvent("mouseenter", { clientX: 40 }));
    await vi.waitFor(() => expect(tip(element)).toContain("running"));
    update([span("r1", 1000, 3000)]);
    await vi.waitFor(() => expect(tip(element)).toContain("2.0s"));
    expect(tip(element)).not.toContain("running");
  });

  test("goes with the thread it was over, though the pointer never left (a thread switched from the keyboard)", async () => {
    const { element, thread, update } = draw([span("r1", 1000, 3000)]);
    const bar = await vi.waitFor(() => {
      const found = element.querySelector(".trj-span");
      expect(found).not.toBeNull();
      return found!;
    });
    bar.dispatchEvent(new MouseEvent("mouseenter", { clientX: 40 }));
    await vi.waitFor(() => expect(tip(element)).toContain("2.0s"));
    // The other thread's records are numbered as its own events are: one has the same id.
    set(thread, "t2");
    update([span("r1", 1500, 4500)]);
    await vi.waitFor(() => expect(element.querySelector(".trj-span")?.getAttribute("style")).toContain("width"));
    await vi.waitFor(() => expect(tip(element)).toBeUndefined());
  });
});

describe("a hover", () => {
  test("is over a span by its record's id, for the thread then shown, until that span is left or another thread shows", () => {
    const over = hoverAfter(NO_HOVER, { _tag: "Entered", thread: "t1", spanId: "r1", x: 40 });
    expect(hoveredSpan(over, "t1", [span("r1", 1000, 3000)])).toEqual(span("r1", 1000, 3000));
    expect(hoveredSpan(over, "t2", [span("r1", 1000, 3000)])).toBeUndefined();
    expect(hoveredSpan(over, "t1", [span("r2", 1000)])).toBeUndefined();
    // The span left after another was entered: the newer hover stays.
    const next = hoverAfter(over, { _tag: "Entered", thread: "t1", spanId: "r2", x: 60 });
    expect(hoverAfter(next, { _tag: "Left", spanId: "r1" })).toBe(next);
    expect(hoverAfter(next, { _tag: "Left", spanId: "r2" })).toBe(NO_HOVER);
    expect(hoverAfter(next, { _tag: "ThreadShown" })).toBe(NO_HOVER);
    expect(hoveredSpan(NO_HOVER, "t1", [span("r1", 1000)])).toBeUndefined();
  });
});
