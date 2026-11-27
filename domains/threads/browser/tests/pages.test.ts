// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { island, view } from "@lemma/web";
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
