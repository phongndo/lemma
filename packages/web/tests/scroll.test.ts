// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { afterDraw, ref, view } from "../src/live.ts";
import { get, set, state } from "../src/reactive.ts";
import { NEAR_END, createStickToBottom } from "../src/scroll.ts";

/** A scroller of `height` showing `client` of it, which scrolls as an element does: within its range. */
const scroller = (height: number, client = 100) => {
  const element = {
    scrollHeight: height,
    clientHeight: client,
    scrollTop: 0,
    scrollTo: ({ top }: { top: number }) => {
      element.scrollTop = Math.max(0, Math.min(top, element.scrollHeight - element.clientHeight));
    },
  };
  return element;
};
/** Once what `follow` and `keep` asked for is done: `follow` waits for what is changing to be drawn. */
const settled = () => new Promise<void>((done) => afterDraw(done));

describe("createStickToBottom", () => {
  it("follows from the start, and keeps the end in view as what it shows grows", async () => {
    const element = scroller(500);
    const stick = createStickToBottom(() => element as unknown as HTMLElement);
    expect(stick.stuck()).toBe(true);
    stick.keep();
    await settled();
    expect(element.scrollTop).toBe(400);
    element.scrollHeight = 800;
    stick.keep();
    await settled();
    expect(element.scrollTop).toBe(700);
  });

  it("stops when the reader scrolls up, not when output outgrows it, and follows again at the end", async () => {
    const element = scroller(500);
    const stick = createStickToBottom(() => element as unknown as HTMLElement);
    stick.follow();
    await settled();
    // Output arrived before the scroll that follows it: the end moved away, but the reader did not scroll up.
    element.scrollHeight = 900;
    stick.onScroll();
    expect(stick.stuck()).toBe(true);
    element.scrollTop = 300;
    stick.onScroll();
    expect(stick.stuck()).toBe(false);
    stick.keep();
    await settled();
    expect(element.scrollTop).toBe(300);
    element.scrollTop = 800 - NEAR_END + 1;
    stick.onScroll();
    expect(stick.stuck()).toBe(true);
  });

  it("follows a place the view put it at only if that is the end, and lets go when told", async () => {
    const element = scroller(500);
    const stick = createStickToBottom(() => element as unknown as HTMLElement);
    element.scrollTop = 120;
    stick.placed();
    expect(stick.stuck()).toBe(false);
    expect(stick.lastTop()).toBe(120);
    element.scrollTop = 400;
    stick.placed();
    expect(stick.stuck()).toBe(true);
    stick.release();
    expect(stick.stuck()).toBe(false);
    stick.follow(true);
    expect(stick.stuck()).toBe(true);
  });
});

const running: Fiber.Fiber<unknown, unknown>[] = [];
afterEach(async () => {
  for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
  document.body.innerHTML = "";
});

describe("createStickToBottom in a view", () => {
  it("goes to the end of what the change it follows draws, asked before the change is drawn", async () => {
    const rows = state(1);
    let element: HTMLElement | undefined;
    // A scroller of a row's height whose rows are each that tall, laid out as an element would be.
    const laidOut = (node: HTMLElement) => {
      let top = 0;
      Object.defineProperties(node, {
        scrollHeight: { get: () => node.childElementCount * 100 },
        clientHeight: { get: () => 100 },
        scrollTop: {
          get: () => top,
          set: (next: number) => {
            top = next;
          },
        },
      });
      node.scrollTo = (({ top: to }: { top: number }) => (top = Math.max(0, Math.min(to, node.scrollHeight - 100)))) as never;
      element = node;
    };
    const Log = view("Log", (h) =>
      h.div.onMount(ref<HTMLDivElement>(laidOut)).children(...Array.from({ length: get(rows) }, (_, n) => h.p.key(String(n)).children(String(n)))),
    );
    const host = document.createElement("div");
    document.body.append(host);
    running.push(Layer.launch(BrowserHost.mount(Log as never, {} as never, host) as Layer.Layer<never>).pipe(Effect.runFork));
    await vi.waitFor(() => expect(element).toBeDefined());
    const stick = createStickToBottom(() => element);
    // As a thread switched to is followed: before what it shows is drawn.
    stick.follow();
    set(rows, 5);
    await vi.waitFor(() => expect(host.querySelectorAll("p")).toHaveLength(5));
    await settled();
    expect(element!.scrollTop).toBe(400);
  });
});
