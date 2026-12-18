// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { Views } from "@lemma/threads";
import type { ThreadView } from "@lemma/threads";
import type { SessionInfo } from "@lemma/sessions";
import { Pages, extendWebPlugin, get, island, pageState, providePageSlots, root, set, state, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService, WebPluginContext, WebPluginDefinition } from "@lemma/web";
import threadView from "../src/index.ts";

/** Slots over plain atoms, which the plugin adds to and the page draws from. */
const fakeSlots = () => {
  const atoms = new Map<string, ReturnType<typeof state<readonly SlotItem<any>[]>>>();
  const atomOf = (slot: Slot<any>) => {
    let found = atoms.get(slot.name);
    if (found === undefined) atoms.set(slot.name, (found = pageState<readonly SlotItem<any>[]>([])));
    return found;
  };
  return {
    list: (slot: Slot<any>) => get(atomOf(slot)),
    first: (slot: Slot<any>) => get(atomOf(slot))[0],
    get: (slot: Slot<any>, id: string) => get(atomOf(slot)).find((item) => item.id === id),
    add: (slot: Slot<any>, item: SlotItem<any>) => {
      set(atomOf(slot), (all) => [...all, item]);
      return () => set(atomOf(slot), (all) => all.filter((each) => each !== item));
    },
    fail: (_slot: Slot<any>, _item: SlotItem<any>, error: unknown) => {
      throw error;
    },
  } as unknown as SlotsService;
};

let definition: WebPluginDefinition<any, any, any> | undefined;
extendWebPlugin(threadView, (found) => (definition = found));

const shown: Island<{}>[] = [];
const ends: (() => void)[] = [];
afterEach(() => {
  for (const each of shown.splice(0)) each.dispose();
  for (const end of ends.splice(0)) end();
  providePageSlots(undefined);
  document.body.innerHTML = "";
  localStorage.clear();
});

const session = (id: string, title: string): SessionInfo => ({ id, title, cwd: "/work", created: 0, updated: 0 }) as unknown as SessionInfo;

/**
 * The plugin set up over fakes, its thread page drawn while `pageShown` holds: threads `a` and `b`, both started, `a`
 * open, its pane open at a trace tab.
 */
const start = () => {
  localStorage.setItem("lemma.threads.view.panes", JSON.stringify({ a: { open: true, tabs: [{ id: "trace-1", view: "trace" }], active: "trace-1" } }));
  const slots = fakeSlots();
  providePageSlots(slots);
  const chat: ThreadView & { readonly id: string } = {
    id: "chat",
    title: "Chat",
    icon: view("Glyph", (h) => h.i()),
    component: view("Chat", (h) => h.p("chat")),
  };
  const trace: ThreadView & { readonly id: string } = {
    id: "trace",
    title: "Trace",
    icon: view("Glyph", (h) => h.i()),
    component: view("Trace", (h) => h.p.class("trace").children("trace")),
  };
  const list = state<readonly SessionInfo[]>([session("a", "First"), session("b", "Second"), session("n", "New thread")]);
  const activeId = state<string | undefined>("a");
  /** Threads with nothing sent yet: a new one. */
  const blankIds = state<ReadonlySet<string>>(new Set(["n"]));
  const renamed: [string, string][] = [];
  const threads = {
    activeId: () => get(activeId),
    active: () => get(list).find((each) => each.id === get(activeId)),
    blank: () => get(blankIds).has(get(activeId) ?? ""),
    busy: () => false,
    running: () => [],
    list: () => get(list),
    loaded: () => true,
    branch: () => [],
    href: (id: string) => `/threads/${id}`,
    preload: () => {},
    rename: async (id: string, title: string) => void renamed.push([id, title]),
  };
  const services = {
    client: { info: () => undefined },
    threads,
    workspace: { workingDir: () => undefined, isStandalone: () => true, projectName: () => "" },
    slots,
    layout: { sidebarHidden: () => false, toggleSidebar: () => {}, closeDrawer: () => {} },
    notify: { toast: () => {}, report: () => {} },
    router: { matchOf: () => ({ params: { id: get(activeId) } }), navigate: () => {}, href: () => "/" },
    webPlugins: { list: () => [] },
    dialogs: { current: () => undefined, open: () => {} },
  };
  const plugin = {
    id: "threads.view",
    action:
      (_name: string, run: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) =>
        void run(...args),
    onCleanup: () => {},
  } as unknown as WebPluginContext<unknown>;
  root((dispose) => {
    ends.push(dispose);
    definition!.setup(services, plugin);
  });
  slots.add(Views, chat);
  slots.add(Views, trace);
  const pageShown = state(true);
  const Page = view("Page", (h) => {
    const page = slots.list(Pages).find((item) => item.id === "thread-view");
    return get(pageShown) && page !== undefined ? h.div(page.component(h, { props: {} })) : h.div();
  });
  const element = document.createElement("div");
  document.body.append(element);
  shown.push(island(Page, {}, element));
  return { element, slots, pageShown, activeId, blankIds, list, renamed };
};

/** Waits for what `find` finds. */
const found = <T>(find: () => T | null | undefined): Promise<T> =>
  vi.waitFor(() => {
    const result = find();
    expect(result).not.toBeNull();
    expect(result).not.toBeUndefined();
    return result!;
  });

const press = (target: Element, type: string, init: PointerEventInit = {}) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, ...init }));

describe("the thread page", () => {
  test("drags the pane's edge as its own: a page drawn again after one left mid-drag is not resizing", async () => {
    const { element, pageShown } = start();
    const edge = await vi.waitFor(() => {
      const found = element.querySelector(".thread-inspector-edge");
      expect(found).not.toBeNull();
      return found!;
    });
    press(edge, "pointerdown");
    await vi.waitFor(() => expect(element.querySelector("main.main")?.classList.contains("resizing")).toBe(true));
    // Away mid-drag (⌘, to Settings): the edge goes with the page, and no release reaches it.
    set(pageShown, false);
    await vi.waitFor(() => expect(element.querySelector("main.main")).toBeNull());
    set(pageShown, true);
    await vi.waitFor(() => expect(element.querySelector("main.main")).not.toBeNull());
    expect(element.querySelector("main.main")?.classList.contains("resizing")).toBe(false);
  });

  test("ends a drag when its pointer lets go", async () => {
    const { element } = start();
    const edge = await vi.waitFor(() => {
      const found = element.querySelector(".thread-inspector-edge");
      expect(found).not.toBeNull();
      return found!;
    });
    press(edge, "pointerdown");
    await vi.waitFor(() => expect(element.querySelector("main.main")?.classList.contains("resizing")).toBe(true));
    press(edge, "pointerup");
    await vi.waitFor(() => expect(element.querySelector("main.main")?.classList.contains("resizing")).toBe(false));
  });

  test("opens the thread card over the thread it was asked on only, never over a new thread once it starts", async () => {
    const { element, activeId, blankIds } = start();
    (await found(() => element.querySelector<HTMLButtonElement>(".main-head .card-toggle"))).click();
    await found(() => element.querySelector(".thread-card"));
    // A new thread: nothing sent, so no card switch.
    set(activeId, "n");
    await vi.waitFor(() => expect(element.querySelector(".main-head .card-toggle")).toBeNull());
    // Its first prompt sent, it has a card, closed until asked for.
    set(blankIds, new Set<string>());
    await found(() => element.querySelector(".main-head .card-toggle"));
    expect(element.querySelector(".thread-card")).toBeNull();
    // Nor does it come back over the thread it was asked on: leaving that thread closed it.
    set(activeId, "a");
    await vi.waitFor(() => expect(element.querySelector(".main-head .card-toggle")?.getAttribute("aria-pressed")).toBe("false"));
    expect(element.querySelector(".thread-card")).toBeNull();
  });

  test("renames the thread its title was edited for, when another thread opens mid-edit, and shows that one's title", async () => {
    const { element, activeId, renamed } = start();
    const title = await found(() => element.querySelector<HTMLElement>(".main-title h1"));
    expect(title.textContent).toBe("First");
    title.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const input = await found(() => element.querySelector<HTMLInputElement>(".main-rename"));
    expect(input.value).toBe("First");
    input.value = "First, renamed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    // Another thread opens (from the keyboard, the sidebar) before the field is left.
    set(activeId, "b");
    await vi.waitFor(() => expect(element.querySelector(".main-title h1")?.textContent).toBe("Second"));
    expect(element.querySelector(".main-rename")).toBeNull();
    expect(renamed).toEqual([["a", "First, renamed"]]);
  });

  test("renames on Enter, and leaves the title as it was on Escape", async () => {
    const { element, renamed } = start();
    const edit = async () => {
      (await found(() => element.querySelector<HTMLElement>(".main-title h1"))).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      return found(() => element.querySelector<HTMLInputElement>(".main-rename"));
    };
    let input = await edit();
    input.value = "Kept as it was";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(element.querySelector(".main-rename")).toBeNull());
    input = await edit();
    input.value = "Renamed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(element.querySelector(".main-rename")).toBeNull());
    expect(renamed).toEqual([["a", "Renamed"]]);
  });
});
