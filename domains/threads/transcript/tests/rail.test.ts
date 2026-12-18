// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { PromptMark } from "@lemma/threads";
import { island, signal, view } from "@lemma/web";
import type { Island } from "@lemma/web";
import { PromptRail } from "../src/rail.ts";

const shown: Island<{}>[] = [];
afterEach(() => {
  for (const each of shown.splice(0)) each.dispose();
  document.body.innerHTML = "";
});

const marksOf = (count: number, prompt = (index: number) => `prompt ${index}`): PromptMark[] =>
  Array.from({ length: count }, (_, index) => ({ key: `k${index}`, prompt: prompt(index), reply: "" }));

/** A rail of `count` prompts, read at the last with the last two in view; what the tracker would set, the test sets. */
const start = (count: number) => {
  const [marks, setMarks] = signal(marksOf(count));
  const [current, setCurrent] = signal(count - 1);
  const [seen, setSeen] = signal<{ first: number; last: number } | undefined>({ first: count - 2, last: count - 1 });
  const Rail = view("Rail", (h) =>
    h.div.children(PromptRail(h, { props: { marks: marks(), current, seen, previous: undefined, next: undefined, room: 100, onJump: () => {} } })),
  );
  const element = document.createElement("div");
  document.body.append(element);
  shown.push(island(Rail, {}, element));
  const ticks = () => [...element.querySelectorAll<HTMLElement>(".prompt-tick")];
  /** Each tick's look: `seen` lit, `pointed`, its `--scale`, the tab stop, the current prompt. */
  const looks = () =>
    ticks().map((tick) =>
      [
        tick.classList.contains("seen") ? "seen" : "",
        tick.classList.contains("pointed") ? "pointed" : "",
        tick.style.getPropertyValue("--scale"),
        tick.tabIndex === 0 ? "stop" : "",
        tick.getAttribute("aria-current") ?? "",
      ]
        .filter((part) => part !== "")
        .join(" "),
    );
  return { element, ticks, looks, setMarks, setCurrent, setSeen };
};

describe("the prompt rail", () => {
  test("lights the ticks in view and marks the current one, painting only the ticks a scroll changes", async () => {
    const { element, ticks, looks, setCurrent, setSeen } = start(6);
    await vi.waitFor(() => expect(ticks()).toHaveLength(6));
    await vi.waitFor(() => expect(looks()).toEqual(["", "", "", "", "seen", "seen stop location"]));
    const before = ticks();
    const changed = new Set<Element>();
    const observer = new MutationObserver((records) => records.forEach((record) => changed.add(record.target as Element)));
    observer.observe(element, { attributes: true, subtree: true, childList: true });
    // A scroll up a prompt.
    setSeen({ first: 3, last: 4 });
    setCurrent(4);
    expect(looks()).toEqual(["", "", "", "seen", "seen stop location", ""]);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    observer.disconnect();
    expect(ticks()).toEqual(before);
    expect([...changed].map((tick) => before.indexOf(tick as HTMLElement)).sort()).toEqual([3, 4, 5]);
  });

  test("lengthens the tick pointed at and its neighbours, and gives the focused one the tab stop", async () => {
    const { element, ticks, looks } = start(6);
    await vi.waitFor(() => expect(ticks()).toHaveLength(6));
    const hit = element.querySelector<HTMLElement>(".prompt-hit")!;
    // happy-dom lays nothing out: the strip has no height, and the pointer picks the first tick.
    hit.dispatchEvent(new MouseEvent("mousemove", { clientY: 0 }));
    expect(looks()).toEqual(["pointed 1", "0.667", "0.417", "", "seen", "seen stop location"]);
    await vi.waitFor(() => expect(element.querySelector(".prompt-card")?.textContent).toContain("prompt 0"));
    hit.dispatchEvent(new MouseEvent("mouseleave"));
    expect(looks()).toEqual(["", "", "", "", "seen", "seen stop location"]);
    ticks()[2]!.focus();
    expect(looks()).toEqual(["0.417", "0.667", "pointed 1 stop", "0.667", "seen 0.417", "seen location"]);
  });

  test("paints the ticks drawn again as a prompt is added, and keeps the look of one whose prompt changed", async () => {
    const { ticks, looks, setMarks, setCurrent, setSeen } = start(4);
    await vi.waitFor(() => expect(looks()).toEqual(["", "", "seen", "seen stop location"]));
    setMarks(marksOf(5));
    await vi.waitFor(() => expect(ticks()).toHaveLength(5));
    expect(looks()).toEqual(["", "", "seen", "seen stop location", ""]);
    expect(ticks()[4]!.getAttribute("aria-label")).toBe("Prompt 5 of 5: prompt 4");
    setSeen({ first: 3, last: 4 });
    setCurrent(4);
    expect(looks()).toEqual(["", "", "", "seen", "seen stop location"]);
    // The last prompt's text changes: its tick is drawn again, and looks as it did.
    setMarks(marksOf(5, (index) => (index === 4 ? "edited" : `prompt ${index}`)));
    await vi.waitFor(() => expect(ticks()[4]!.getAttribute("aria-label")).toBe("Prompt 5 of 5: edited"));
    expect(looks()).toEqual(["", "", "", "seen", "seen stop location"]);
  });
});
