// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { MarkdownPart } from "@lemma/look";
import type { MarkdownProps } from "@lemma/look";
import { Views, emptyLive } from "@lemma/threads";
import type { LiveState, LogState } from "@lemma/threads";
import { assistant, branch, user } from "@lemma/threads/testing";
import type { EventData, SessionEvent } from "@lemma/sessions";
import { Contained, extendWebPlugin, get, island, pageState, providePageSlots, root, set, signal, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService, WebPluginContext, WebPluginDefinition } from "@lemma/web";
import transcript from "../src/index.ts";

/** Slots over plain atoms, which the plugin adds to and the page draws from. */
const fakeSlots = () => {
  const atoms = new Map<string, ReturnType<typeof pageState<readonly SlotItem<any>[]>>>();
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
extendWebPlugin(transcript, (found) => (definition = found));

const shown: Island<{}>[] = [];
const ends: (() => void)[] = [];
afterEach(() => {
  for (const each of shown.splice(0)) each.dispose();
  for (const end of ends.splice(0)) end();
  providePageSlots(undefined);
  document.body.innerHTML = "";
});

const PlainMarkdown = view<MarkdownProps>("PlainMarkdown", (h, props) => h.div.class("md", props.class).children(props.text));

/** A few animation frames: the view settles two frames after its log has loaded, and saves a place a frame after a scroll. */
const frames = (count = 4) =>
  new Promise<void>((resolve) => {
    const next = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => next(left - 1)));
    next(count);
  });

const thread = (prompt: string): EventData[] => [
  { type: "turn-start", turnId: "t1" },
  user(prompt, "t1"),
  { type: "message", turnId: "t1", stepId: "s1", message: assistant([{ type: "text", text: "Hello" }]) },
  { type: "turn-end", turnId: "t1", reason: "done" },
];

/**
 * The transcript at an address whose hash is `hash`, with `saved` kept with its history entry. Each address (thread
 * and hash) stands for an entry of its own; `writes` holds what the view kept in each, in order.
 */
const start = (events: readonly EventData[], options: { readonly hash: string; readonly saved?: unknown }) => {
  const slots = fakeSlots();
  providePageSlots(slots);
  slots.add(MarkdownPart, { id: "markdown", component: PlainMarkdown });
  const [log] = signal<readonly SessionEvent[]>(branch(...events));
  const [live] = signal<LiveState>(emptyLive);
  const [logState, setLogState] = signal<LogState>({ loaded: true });
  const [hash, setHash] = signal(options.hash);
  const [activeId, setActiveId] = signal("s1");
  const entryOf = () => `${activeId()}${hash()}`;
  const saved = new Map<string, unknown>([[`s1${options.hash}`, options.saved]]);
  const writes: [string, unknown][] = [];
  const threads = {
    activeId,
    active: () => undefined,
    busy: () => false,
    branch: log,
    live,
    log: logState,
    queue: () => [],
    href: (id: string) => `/t/${id}`,
    withdraw: () => {},
  };
  const services = {
    client: { info: () => undefined },
    threads,
    router: {
      location: () => ({ hash: hash() }),
      entry: () => {
        const at = entryOf();
        return {
          get: () => saved.get(at),
          set: (value: unknown) => {
            writes.push([at, value]);
            saved.set(at, value);
          },
        };
      },
    },
    slots,
    webPlugins: { list: () => [] },
    notify: { toast: () => {}, report: () => {} },
  };
  const plugin = {
    id: "threads.transcript",
    config: { expandTools: false, foldWork: true, promptRail: false },
    action:
      (_name: string, run: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) =>
        void run(...args),
    after: (ms: number, run: () => void) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    onCleanup: () => {},
  } as unknown as WebPluginContext<unknown>;
  root((dispose) => {
    ends.push(dispose);
    definition!.setup(services, plugin);
  });
  const Page = view("Page", (h) => {
    const item = slots.list(Views)[0]!;
    return h.div(Contained(h, { slot: Views, item, component: item.component }));
  });
  const element = document.createElement("div");
  document.body.append(element);
  shown.push(island(Page, {}, element));
  return { element, setLogState, setHash, setActiveId, writes };
};

describe("a linked prompt", () => {
  test("is gone to once, not again as the log says it loaded anew (a reconnect)", async () => {
    // e2 is the first prompt.
    const { element, setLogState } = start(thread("first"), { hash: "#prompt-e2" });
    await vi.waitFor(() => expect(element.querySelector<HTMLElement>('[data-prompt="e2"]')?.dataset.linked).toBe(""));
    const prompt = element.querySelector<HTMLElement>('[data-prompt="e2"]')!;
    // The reader moves on; the mark fades.
    delete prompt.dataset.linked;
    // A reconnect: the log loaded again, as a new value saying the same.
    setLogState({ loaded: true });
    await frames();
    expect(prompt.dataset.linked).toBeUndefined();
  });

  test("gives way to the place kept with the history entry", async () => {
    // Back to an address that links a prompt, where the reader had scrolled elsewhere.
    const { element } = start(thread("first"), { hash: "#prompt-e2", saved: { key: "t1", offset: 40 } });
    await vi.waitFor(() => expect(element.querySelector('[data-prompt="e2"]')).not.toBeNull());
    await frames();
    expect(element.querySelector<HTMLElement>('[data-prompt="e2"]')!.dataset.linked).toBeUndefined();
  });

  test("followed in the thread shown, is gone to", async () => {
    const { element, setHash } = start(thread("first"), { hash: "" });
    await vi.waitFor(() => expect(element.querySelector('[data-prompt="e2"]')).not.toBeNull());
    await frames();
    expect(element.querySelector<HTMLElement>('[data-prompt="e2"]')!.dataset.linked).toBeUndefined();
    setHash("#prompt-e2");
    await vi.waitFor(() => expect(element.querySelector<HTMLElement>('[data-prompt="e2"]')!.dataset.linked).toBe(""));
  });
});

describe("the place kept with a history entry", () => {
  test("is the entry's that was scrolled, not the one shown by the time it is saved", async () => {
    const { element, setActiveId, writes } = start(thread("first"), { hash: "" });
    await vi.waitFor(() => expect(element.querySelector('[data-prompt="e2"]')).not.toBeNull());
    await frames();
    writes.length = 0;
    // A scroll, then another thread opened before the frame that saves it.
    element.querySelector(".scroller")!.dispatchEvent(new Event("scroll"));
    setActiveId("s2");
    await frames();
    expect(writes.filter(([entry]) => entry === "s2")).toEqual([]);
  });
});
