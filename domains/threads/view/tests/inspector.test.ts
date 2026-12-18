// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Views } from "@lemma/threads";
import type { ThreadsService, ThreadView } from "@lemma/threads";
import { island, providePageSlots, root, signal, view } from "@lemma/web";
import type { Island, RouterService, Slot, SlotsService } from "@lemma/web";
import { createInspector } from "../src/inspector.ts";
import type { PaneProps } from "../src/inspector.ts";

/**
 * The tabs' drag, as far as the pane meets it: what it tells of a tab picked up and dropped, heard here. Destroyed, it
 * ends a drag under way without telling (dnd-kit's manager can: `destroy` stops it only when it can still abort it).
 */
const dnd = vi.hoisted(() => ({ dragging: undefined as ((id: string | undefined) => void) | undefined, managers: 0, destroyed: 0 }));
vi.mock("../src/tabs-dnd.ts", () => ({
  sortableTabs: (options: { readonly dragging: (id: string | undefined) => void }) => {
    dnd.dragging = options.dragging;
    dnd.managers++;
    return { destroy: () => void dnd.destroyed++, dragOperation: { status: { idle: true } } };
  },
  Sortable: class {
    readonly id: string;
    index: number;
    readonly manager: unknown;
    constructor(input: { readonly id: string; readonly index: number }, manager: unknown) {
      this.id = input.id;
      this.index = input.index;
      this.manager = manager;
    }
    destroy() {}
    refreshShape() {}
  },
}));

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

/** An inspector for thread `t1`, its pane open at a trace tab, drawn into the page (`whileOpen`: as the page draws it, while it is open). */
const draw = (options: { readonly whileOpen?: boolean } = {}) => {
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
  const props: PaneProps = { share: 0.4, resize: () => {}, resizeTo: () => {}, reset: () => {}, most: () => 800 };
  const Page = view("Page", (h) => (inspector.open() ? inspector.Pane(h, { props }) : null));
  drawn.push(options.whileOpen === true ? (island<{}>(Page, {}, element) as unknown as Island<PaneProps>) : island<PaneProps>(inspector.Pane, props, element));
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

  it("marks the tab dragged until it drops, and a pane closed mid-drag opens again with none dragged", async () => {
    const before = dnd.managers;
    const { inspector, element } = draw({ whileOpen: true });
    const tab = () => element.querySelector(".thread-inspector-tab");
    // Made for the first tab placed, once dnd-kit has loaded.
    await vi.waitFor(() => expect(dnd.managers).toBe(before + 1));
    const managers = dnd.managers;
    dnd.dragging!("trace-a");
    await vi.waitFor(() => expect(tab()?.classList.contains("dragging")).toBe(true));
    dnd.dragging!(undefined);
    await vi.waitFor(() => expect(tab()?.classList.contains("dragging")).toBe(false));
    // Picked up again, then the pane closes (⌘I): its drag goes with it, and tells nothing as it does.
    dnd.dragging!("trace-a");
    await vi.waitFor(() => expect(tab()?.classList.contains("dragging")).toBe(true));
    const destroyed = dnd.destroyed;
    inspector.toggle();
    await vi.waitFor(() => expect(tab()).toBeNull());
    expect(dnd.destroyed).toBe(destroyed + 1);
    inspector.toggle();
    await vi.waitFor(() => expect(tab()).not.toBeNull());
    expect(tab()?.classList.contains("dragging")).toBe(false);
    // The pane drawn anew has a drag of its own.
    await vi.waitFor(() => expect(dnd.managers).toBe(managers + 1));
  });
});
