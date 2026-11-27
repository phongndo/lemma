// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Views } from "@lemma/threads";
import type { ThreadsService, ThreadView } from "@lemma/threads";
import { island, providePageSlots, root, signal, view } from "@lemma/web";
import type { Island, RouterService, Slot, SlotsService } from "@lemma/web";
import { createInspector } from "../src/inspector.ts";
import type { PaneProps } from "../src/inspector.ts";

const Glyph = view("Glyph", (h) => h.i.class("glyph"));
const views: readonly (ThreadView & { readonly id: string })[] = [
  { id: "chat", title: "Chat", icon: Glyph, component: view("Chat", (h) => h.p("chat")) },
  {
    id: "trace",
    title: "Trace",
    icon: Glyph,
    letter: "t",
    component: view<{ readonly tab?: string }>("Trace", (h, props) => h.p.class("trace").children(`trace ${props.tab}`)),
  },
];
const slots = {
  list: (slot: Slot<any>) => (slot === Views ? views : []),
  first: (slot: Slot<any>) => (slot === Views ? views[0] : undefined),
  get: () => undefined,
  add: () => () => {},
  fail: (_slot: unknown, _item: unknown, error: unknown) => {
    throw error;
  },
} as unknown as SlotsService;

const drawn: Island<PaneProps>[] = [];
afterEach(() => {
  for (const each of drawn.splice(0)) each.dispose();
  providePageSlots(undefined);
  document.body.innerHTML = "";
  localStorage.clear();
});

/** An inspector for thread `t1`, its pane open at a trace tab, drawn into the page. */
const draw = () => {
  localStorage.setItem("lemma.threads.view.panes", JSON.stringify({ t1: { open: true, tabs: [{ id: "trace-a", view: "trace" }], active: "trace-a" } }));
  providePageSlots(slots);
  const [activeId] = signal<string | undefined>("t1");
  const threads = {
    activeId,
    loaded: () => true,
    list: () => [{ id: "t1" }],
    href: (id: string) => `/threads/${id}`,
  } as unknown as ThreadsService;
  const router = { matchOf: () => undefined, navigate: () => {} } as unknown as RouterService;
  const inspector = root(() => createInspector({ threads, slots, router, keysOf: () => undefined, focusChat: () => {}, menuOpened: () => {} }));
  const element = document.createElement("div");
  document.body.append(element);
  drawn.push(island<PaneProps>(inspector.Pane, { share: 0.4, resize: () => {}, resizeTo: () => {}, reset: () => {}, most: () => 800 }, element));
  return { inspector, element };
};

describe("the inspection pane", () => {
  it("draws its tabs, its menu of views, and the tab shown's view", async () => {
    const { inspector, element } = draw();
    expect(inspector.open()).toBe(true);
    await vi.waitFor(() => expect(element.querySelector(".thread-inspector")).not.toBeNull());
    const pane = element.querySelector<HTMLElement>(".thread-inspector")!;
    expect(pane.getAttribute("aria-label")).toBe("Inspection pane");
    expect(pane.style.getPropertyValue("--pane-width")).toBe("40%");
    const tab = pane.querySelector(".thread-inspector-tab.shown .thread-inspector-open")!;
    expect(tab.getAttribute("aria-current")).toBe("true");
    expect(tab.textContent).toBe("Trace");
    expect(pane.querySelector(".thread-inspector-view")?.getAttribute("aria-label")).toBe("Trace");
    expect(pane.querySelector(".trace")?.textContent).toBe("trace trace-a");
  });

  it("closes a tab from its ×, closing the pane with its last", async () => {
    const { inspector, element } = draw();
    await vi.waitFor(() => expect(element.querySelector(".thread-inspector-close")).not.toBeNull());
    element.querySelector<HTMLButtonElement>(".thread-inspector-close")!.click();
    await vi.waitFor(() => expect(inspector.open()).toBe(false));
  });
});
