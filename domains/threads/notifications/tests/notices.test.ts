// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { Layers } from "@lemma/frame";
import { SettingRowPart } from "@lemma/look";
import type { SettingRowProps } from "@lemma/look";
import { SettingsGroups } from "@lemma/settings";
import { ThreadWaits } from "@lemma/threads";
import type { ThreadAttention } from "@lemma/threads";
import type { SessionInfo } from "@lemma/sessions";
import { batch, extendWebPlugin, get, island, pageState, providePageSlots, root, set, state, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService, WebPluginContext, WebPluginDefinition } from "@lemma/web";
import notifications from "../src/index.ts";
import { SETTLE_MS } from "../src/model.ts";

/** Slots over plain atoms, which the plugin adds to and the test draws from. */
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
extendWebPlugin(notifications, (found) => (definition = found));

const shown: Island<{}>[] = [];
const ends: (() => void)[] = [];
afterEach(() => {
  for (const each of shown.splice(0)) each.dispose();
  for (const end of ends.splice(0)) end();
  providePageSlots(undefined);
  document.body.innerHTML = "";
  localStorage.clear();
  vi.restoreAllMocks();
});

const session = (id: string, title: string): SessionInfo => ({ id, title, cwd: "/work", created: 0, updated: 0 }) as unknown as SessionInfo;
const waiting = (since: number): ThreadAttention => ({ state: "waiting", label: "Needs approval", since });

/**
 * The plugin set up over fakes, its notices and its System settings drawn, with the person looking at the page: the
 * threads' list not loaded yet, as a page that has just loaded has it.
 */
const start = () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const slots = fakeSlots();
  providePageSlots(slots);
  slots.add(SettingRowPart, { id: "row", component: view<SettingRowProps>("Row", (h, props) => h.div(props.children)) });
  const loaded = state(false);
  const list = state<readonly SessionInfo[]>([]);
  const attention = state<ReadonlyMap<string, ThreadAttention>>(new Map());
  const activeId = state<string | undefined>(undefined);
  const selected: string[] = [];
  const threads = {
    loaded: () => get(loaded),
    list: () => get(list),
    attention: () => get(attention),
    activeId: () => get(activeId),
    select: async (id: string) => void selected.push(id),
  };
  /** The timers the plugin started: how long, and what each runs. */
  const timers: { readonly ms: number; readonly run: () => void; stopped: boolean }[] = [];
  const plugin = {
    id: "threads.notifications",
    listen: () => () => {},
    onCleanup: () => {},
    action:
      (_name: string, run: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) =>
        void run(...args),
    after: (ms: number, run: () => void) => {
      const timer = { ms, run, stopped: false };
      timers.push(timer);
      return () => void (timer.stopped = true);
    },
  } as unknown as WebPluginContext<unknown>;
  const services = {
    threads,
    slots,
    workspace: { isStandalone: () => false, projectName: () => "lemma" },
    settings: { open: () => {} },
  };
  root((dispose) => {
    ends.push(dispose);
    definition!.setup(services, plugin);
  });
  const Page = view("Page", (h) => {
    const layer = slots.list(Layers).find((item) => item.id === "thread-notices");
    const system = slots.list(SettingsGroups).find((item) => item.id === "notifications.system");
    return h.div(layer === undefined ? null : layer.component(h, { props: {} }), ...(system?.entries() ?? []).map((entry) => entry.view(h, { props: {} })));
  });
  const element = document.createElement("div");
  document.body.append(element);
  shown.push(island(Page, {}, element));
  const notices = () => [...element.querySelectorAll<HTMLElement>(".thread-notice")];
  return { element, slots, loaded, list, attention, activeId, selected, timers, notices };
};

describe("thread notices", () => {
  test("take the threads waiting when the list loads as what was so before the page, and tell of what arrives after", async () => {
    const { loaded, list, attention, notices } = start();
    // The list loads: thread a has waited since before this page (a reload).
    batch(() => {
      set(list, [session("a", "Waiting from before"), session("b", "Asks now")]);
      set(attention, new Map([["a", waiting(1)]]));
      set(loaded, true);
    });
    await Promise.resolve();
    expect(notices()).toHaveLength(0);
    // Then b begins waiting: that is news.
    set(
      attention,
      new Map([
        ["a", waiting(1)],
        ["b", waiting(2)],
      ]),
    );
    await vi.waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()[0]!.querySelector(".thread-notice-title")?.textContent).toBe("Asks now");
  });

  test("take what a source of waits hears after the list loads as what was so before the page", async () => {
    const { slots, loaded, list, attention, notices } = start();
    const heard = state(false);
    slots.add(ThreadWaits, { id: "test.waits", waiting: () => undefined, loaded: () => get(heard) });
    batch(() => {
      set(list, [session("a", "Waiting from before"), session("b", "Asks now")]);
      set(loaded, true);
    });
    await Promise.resolve();
    // The source hears after the list (the ask tool's list, the host's questions): a has waited since before this page.
    batch(() => {
      set(attention, new Map([["a", waiting(1)]]));
      set(heard, true);
    });
    await Promise.resolve();
    expect(notices()).toHaveLength(0);
    // Then b begins waiting: that is news.
    set(
      attention,
      new Map([
        ["a", waiting(1)],
        ["b", waiting(2)],
      ]),
    );
    await vi.waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()[0]!.querySelector(".thread-notice-title")?.textContent).toBe("Asks now");
  });

  test("wait for a source of waits that never hears only until the settling is overdue", async () => {
    const { slots, loaded, list, attention, timers, notices } = start();
    slots.add(ThreadWaits, { id: "test.waits", waiting: () => undefined, loaded: () => false });
    batch(() => {
      set(list, [session("a", "Waiting from before"), session("b", "Asks now")]);
      set(loaded, true);
    });
    // While the source may yet hear, what shows was so before the page.
    set(attention, new Map([["a", waiting(1)]]));
    await Promise.resolve();
    expect(notices()).toHaveLength(0);
    const settling = timers.filter((timer) => timer.ms === SETTLE_MS && !timer.stopped);
    expect(settling).toHaveLength(1);
    settling[0]!.run();
    // What arrives after the settling is told.
    set(
      attention,
      new Map([
        ["a", waiting(1)],
        ["b", waiting(2)],
      ]),
    );
    await vi.waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()[0]!.querySelector(".thread-notice-title")?.textContent).toBe("Asks now");
  });

  test("tell nothing of what changes while the list is still loading", async () => {
    const { loaded, list, attention, notices } = start();
    set(attention, new Map([["a", waiting(1)]]));
    batch(() => {
      set(list, [session("a", "Waiting from before")]);
      set(loaded, true);
    });
    await Promise.resolve();
    expect(notices()).toHaveLength(0);
  });

  test("show a sample from Try it, which opens no thread, and goes on its own clock whatever the threads do", async () => {
    const { element, loaded, list, attention, selected, timers, notices } = start();
    batch(() => {
      set(list, [session("a", "A thread")]);
      set(loaded, true);
    });
    const tryIt = await vi.waitFor(() => {
      const found = [...element.querySelectorAll("button")].find((button) => button.textContent === "Try it");
      expect(found).not.toBeUndefined();
      return found!;
    });
    tryIt.click();
    await vi.waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()[0]!.querySelector(".thread-notice-title")?.textContent).toBe("A thread waiting on you");
    // A thread starting a turn changes nothing of it.
    set(attention, new Map([["a", { state: "working", label: "Working", since: 3 } satisfies ThreadAttention]]));
    await Promise.resolve();
    await Promise.resolve();
    expect(notices()).toHaveLength(1);
    // It goes after a while, as a turn's end does, rather than wait to be answered as a thread waiting does.
    const clock = timers.filter((timer) => !timer.stopped);
    expect(clock.map((timer) => timer.ms)).toEqual([8000]);
    // Clicked, it goes, and opens no thread.
    notices()[0]!.querySelector<HTMLButtonElement>(".thread-notice-open")!.click();
    await vi.waitFor(() => expect(notices()).toHaveLength(0));
    expect(selected).toEqual([]);
  });
});
