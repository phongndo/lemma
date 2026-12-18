// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
import { HtmlMessages } from "@lemma/tools/html";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHtmlFrame } from "../src/frame.ts";
import type { FrameHandle } from "../src/frame.ts";

const running: Fiber.Fiber<unknown, unknown>[] = [];
const mount = (component: unknown, props: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(Layer.launch(BrowserHost.mount(component as never, props as never, element) as Layer.Layer<never>).pipe(Effect.runFork));
  return element;
};
afterEach(async () => {
  for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
  document.body.innerHTML = "";
});

/** The plugin's handle, run at once: its listeners on the target, its timers as timeouts. */
const handle: FrameHandle = {
  listen: (target, type, listener) => {
    const on = target as EventTarget;
    on.addEventListener(type, listener as EventListener);
    return () => on.removeEventListener(type, listener as EventListener);
  },
  after: (ms, run) => {
    const timer = setTimeout(() => run(new AbortController().signal), ms);
    return () => clearTimeout(timer);
  },
  action:
    (_name, run) =>
    (...args) =>
      void run(...args),
};

describe("the page's frame", () => {
  it("is sandboxed, and takes the height its page reports in the same frame, loading nothing again", async () => {
    const element = mount(makeHtmlFrame(handle), { html: "<p>hello</p>", title: "A page" });
    await vi.waitFor(() => expect(element.querySelector("iframe")).not.toBeNull());
    const frame = element.querySelector("iframe")!;
    expect(frame.getAttribute("class")).toBe("html-frame");
    expect(frame.getAttribute("title")).toBe("A page");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.getAttribute("tabindex")).toBe("0");
    expect(frame.getAttribute("srcdoc")).toContain("<p>hello</p>");
    expect(frame.style.height).toBe("160px");
    const srcdoc = frame.getAttribute("srcdoc");
    window.dispatchEvent(new MessageEvent("message", { data: { type: HtmlMessages.height, height: 300 }, source: frame.contentWindow }));
    await vi.waitFor(() => expect(frame.style.height).toBe("300px"));
    expect(element.querySelector("iframe")).toBe(frame);
    expect(frame.getAttribute("srcdoc")).toBe(srcdoc);
  });

  it("starts at the height it took before, never showing the first guess", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const first: string[] = [];
    const watch = new MutationObserver(() => {
      const frame = document.querySelector("iframe");
      if (frame !== null && frame.style.height !== "" && first.length === 0) first.push(frame.style.height);
    });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] });
    try {
      const element = mount(makeHtmlFrame(handle), { html: "<p>again</p>", title: "Again", known: (at: number) => (at === 600 ? 153 : undefined) });
      await vi.waitFor(() => expect(element.querySelector("iframe")?.style.height).toBe("153px"));
      await vi.waitFor(() => expect(first).toEqual(["153px"]));
    } finally {
      watch.disconnect();
      width.mockRestore();
    }
  });

  it("follows the look in every frame with one subscription, held while a frame is drawn", async () => {
    // Counts the observers watching now: the look's changes are heard through them.
    let watching = 0;
    vi.stubGlobal(
      "MutationObserver",
      class extends MutationObserver {
        override observe(target: Node, options?: MutationObserverInit) {
          watching++;
          super.observe(target, options);
        }
        override disconnect() {
          watching--;
          super.disconnect();
        }
      },
    );
    try {
      const HtmlFrame = makeHtmlFrame(handle);
      const first = mount(HtmlFrame, { html: "<p>one</p>", title: "One" });
      await vi.waitFor(() => expect(first.querySelector("iframe")).not.toBeNull());
      const one = watching;
      expect(one).toBeGreaterThan(0);
      const second = mount(HtmlFrame, { html: "<p>two</p>", title: "Two" });
      await vi.waitFor(() => expect(second.querySelector("iframe")).not.toBeNull());
      expect(watching).toBe(one);
      const posts = [first, second].map((element) => vi.spyOn(element.querySelector("iframe")!.contentWindow!, "postMessage"));
      document.documentElement.dataset.theme = "dark";
      await vi.waitFor(() => expect(posts.map((post) => post.mock.calls.length)).toEqual([1, 1]));
      expect(posts[0]!.mock.calls[0]![0]).toMatchObject({ type: HtmlMessages.theme });
      for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
      expect(watching).toBe(0);
    } finally {
      delete document.documentElement.dataset.theme;
      vi.unstubAllGlobals();
    }
  });

  it("fills its box when asked, with no height of its own", async () => {
    const element = mount(makeHtmlFrame(handle), { html: "<p>full</p>", title: "Full", fill: true });
    await vi.waitFor(() => expect(element.querySelector("iframe")).not.toBeNull());
    const frame = element.querySelector("iframe")!;
    expect(frame.getAttribute("class")).toBe("html-frame html-frame-fill");
    expect(frame.getAttribute("style")).toBeNull();
  });
});
