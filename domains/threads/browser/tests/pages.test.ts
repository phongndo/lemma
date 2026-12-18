// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { island, registry, root, view } from "@lemma/web";
import { PageLayer, createPages } from "../src/pages.ts";

const islands: { readonly dispose: () => void }[] = [];
afterEach(() => {
  for (const each of islands.splice(0)) each.dispose();
  document.body.innerHTML = "";
});

const listen = (target: EventTarget, type: string, listener: () => void) => {
  target.addEventListener(type, listener);
  return () => target.removeEventListener(type, listener);
};

describe("the pages' layer", () => {
  test("holds each tab's page in a frame of its own, out of sight until its tab shows it, never moving it", async () => {
    const pages = createPages();
    const page = pages.pageFor("tab-1", "http://localhost:5173/");
    // Out of the document: happy-dom loads no frame's page, and says so for each one placed in it.
    const element = document.createElement("div");
    islands.push(
      island(
        view("Layer", (h) => PageLayer(h, { pages, listen })),
        {},
        element,
      ),
    );
    await vi.waitFor(() => expect(element.querySelector(".browser-page iframe")).toBe(page.element));
    const frame = element.querySelector<HTMLElement>(".browser-page")!;
    expect(frame.dataset.paneTab).toBe("tab-1");
    expect(frame.hasAttribute("inert")).toBe(true);
    expect(frame.style.left).toBe("-100000px");
    // Its tab shows it: the frame goes over the place, with the same page in it.
    const place = document.createElement("div");
    document.body.append(place);
    place.getBoundingClientRect = () => ({ left: 10, top: 20, width: 300, height: 200, right: 310, bottom: 220, x: 10, y: 20, toJSON: () => ({}) });
    page.setPlace(place);
    await vi.waitFor(() => expect(frame.style.left).toBe("10px"));
    expect(frame.style.width).toBe("300px");
    expect(frame.hasAttribute("inert")).toBe(false);
    expect(frame.querySelector("iframe")).toBe(page.element);
    // A second tab's page comes beside it, and the first stays where it was.
    const second = pages.pageFor("tab-2");
    await vi.waitFor(() => expect(element.querySelectorAll(".browser-page").length).toBe(2));
    expect(element.querySelector('[data-pane-tab="tab-2"] iframe')).toBe(second.element);
    expect(element.contains(frame)).toBe(true);
    expect(frame.querySelector("iframe")).toBe(page.element);
    // Its tab closing lets go of it.
    pages.keepOnly(new Set(["tab-2"]));
    await vi.waitFor(() => expect(element.querySelectorAll(".browser-page").length).toBe(1));
  });
});

describe("a tab's page", () => {
  test("goes, with its frame and all it holds, as its tab closes", async () => {
    const nodes = () => registry.getNodes().size;
    const pages = root(() => createPages());
    const element = document.createElement("div");
    islands.push(
      island(
        view("Layer", (h) => PageLayer(h, { pages, listen })),
        {},
        element,
      ),
    );
    /** A tab opened at a page, shown, read as its toolbar reads it, then closed. */
    const openAndClose = async (tab: string) => {
      const page = pages.pageFor(tab, "http://localhost:5173/");
      await vi.waitFor(() => expect(element.querySelectorAll(".browser-page").length).toBe(1));
      const place = document.createElement("div");
      document.body.append(place);
      page.setPlace(place);
      void [page.url(), page.title(), page.loading(), page.failure(), page.canGoBack(), page.devtools(), page.place()];
      page.go("http://localhost:5173/next");
      pages.keepOnly(new Set());
      await vi.waitFor(() => expect(element.querySelectorAll(".browser-page").length).toBe(0));
      place.remove();
    };
    await openAndClose("tab-0");
    const before = nodes();
    for (let tab = 1; tab <= 5; tab++) await openAndClose(`tab-${tab}`);
    await vi.waitFor(() => expect(nodes()).toBeLessThanOrEqual(before));
  });
});
