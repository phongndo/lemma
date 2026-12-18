// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { SessionInfo } from "@lemma/sessions";
import { SidebarRowPart, ThreadActions } from "@lemma/threads";
import type { SidebarRowProps, ThreadAction, ThreadAttention, ThreadDraft, ThreadsService } from "@lemma/threads";
import { afterDraw, get, island, memo, providePageSlots, set, state, view } from "@lemma/web";
import type { Slot, SlotItem, SlotsService } from "@lemma/web";
import { noMarks, nestedAgents, sections } from "../src/list.ts";
import { makeThreadRow } from "../src/row.ts";
import { makeSidebar } from "../src/sidebar.ts";
import type { Deps } from "../src/sidebar.ts";

const islands: { readonly dispose: () => void }[] = [];
afterEach(() => {
  for (const each of islands.splice(0)) each.dispose();
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

// happy-dom has no Web Animations or popovers, which dnd-kit's feedback uses as a thread is dragged.
beforeAll(() => {
  const none = (): [] => [];
  (document as unknown as { getAnimations: () => [] }).getAnimations ??= none;
  (Element.prototype as unknown as { getAnimations: () => [] }).getAnimations ??= none;
  (HTMLElement.prototype as unknown as { showPopover: () => void }).showPopover ??= () => {};
  (HTMLElement.prototype as unknown as { hidePopover: () => void }).hidePopover ??= () => {};
});

const plugin = {
  after: (ms: number, run: () => void) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  listen: (target: EventTarget, type: string, listener: (event: Event) => void, options?: AddEventListenerOptions) => {
    target.addEventListener(type, listener, options);
    return () => target.removeEventListener(type, listener, options);
  },
  action:
    <A extends unknown[]>(_name: string, run: (...args: A) => unknown) =>
    (...args: A) =>
      void run(...args),
} as never;

const thread = (id: string, at: number, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  cwd: "/repo",
  createdAt: at,
  updatedAt: at,
  lastSeq: 1,
  title: `Thread ${id}`,
  ...extra,
});

/** The page's slots, holding the row part (what the sidebar draws its threads with) and the threads' menu items. */
const pageSlots = (actions: readonly SlotItem<ThreadAction>[], fail: SlotsService["fail"], rowPart: unknown = makeThreadRow(plugin)): SlotsService => {
  const row: readonly SlotItem<any>[] = [{ id: "sidebar.row", component: rowPart }];
  const items = (slot: Slot<any>): readonly SlotItem<any>[] => (slot === SidebarRowPart ? row : slot === ThreadActions ? actions : []);
  return { list: items, first: (slot: Slot<any>) => items(slot)[0], get: () => undefined, fail } as unknown as SlotsService;
};

interface DrawOptions {
  readonly drafts?: ReadonlyMap<string, ThreadDraft>;
  readonly actions?: readonly SlotItem<ThreadAction>[];
  readonly fail?: SlotsService["fail"];
  /** Draws the row part with this, in place of the plugin's own. */
  readonly rowPart?: unknown;
  /** Hears each draw of a thread's item, as it asks for the thread's address. */
  readonly onItemDraw?: (id: string) => void;
}

const drawSidebar = (sessions: readonly SessionInfo[], options: DrawOptions = {}) => {
  const { drafts = new Map(), actions = [], fail = () => {} } = options;
  const list = state(sessions);
  const activeId = state<string | undefined>(undefined);
  const running = state<readonly string[]>([]);
  const attention = state<ReadonlyMap<string, ThreadAttention>>(new Map());
  const now = state(60_000);
  // As the plugin makes them: a new map of the threads, and of their attention, on every change to the list.
  const byId = memo(() => new Map(get(list).map((session) => [session.id, session])));
  const attentionNow = memo(() => new Map([...get(attention)].map(([id, each]) => [id, { ...each }] as const)));
  const threads = {
    list: () => get(list),
    activeId: () => get(activeId),
    running: () => get(running),
    drafts: () => drafts,
    href: (id: string) => {
      options.onItemDraw?.(id);
      return `/t/${id}`;
    },
    select: async (id: string) => set(activeId, id),
    rename: async () => {},
    setDraft: () => {},
    remove: async () => {},
    preload: () => {},
  } as unknown as ThreadsService;
  const lists = memo(() => sections(get(list), noMarks));
  const agents = memo(() => nestedAgents(get(list)));
  const slots = pageSlots(actions, fail, options.rowPart);
  const deps: Deps = {
    threads,
    slots,
    layout: { toggleSidebar: () => {}, closeDrawer: () => {}, sidebarHidden: () => false },
    now: () => get(now),
    lists,
    sessionOf: (id) => byId().get(id),
    agents,
    attention: (id) => {
      get(list);
      return attentionNow().get(id);
    },
    place: () => ({ project: "lemma", worktree: false }),
    archive: () => {},
    unarchive: () => {},
    pin: () => {},
    archivedAt: () => undefined,
    drafts: () => get(list).filter((session) => session.lastSeq === 0 && drafts.has(session.id)),
    drop: async () => {},
    marks: () => noMarks,
    shortcut: () => undefined,
    keysOf: () => undefined,
  };
  providePageSlots(slots);
  const element = document.createElement("div");
  document.body.append(element);
  islands.push(island(makeSidebar(deps, plugin), { onPick: () => {} }, element));
  return { element, list, activeId, running, attention, now };
};

/** The draws a change set off are done: Effect UI draws in microtasks, before the next frame. */
const drawn = () => new Promise<void>((resolve) => afterDraw(resolve));

const sorted = (element: Element) =>
  [...element.querySelectorAll("ul.sorted > li")].map(
    (li) => `${li.getAttribute("data-section")}:${li.querySelector(".thread-title")?.textContent ?? li.className}`,
  );

describe("the sidebar", () => {
  test("lists the drafts, then the pinned and the active under their heads, with a thread's agents under it, and the archived folded", async () => {
    const { element } = drawSidebar(
      [
        thread("a", 3, { pinned: true }),
        thread("b", 2),
        thread("c", 1),
        thread("agent", 4, { parent: { sessionId: "b" } } as Partial<SessionInfo>),
        thread("old", 0, { archived: true }),
        thread("draft", 5, { lastSeq: 0 }),
      ],
      { drafts: new Map([["draft", { text: "Write the docs\nand more", images: [] } as unknown as ThreadDraft]]) },
    );
    await vi.waitFor(() => expect(element.querySelectorAll("ul.sorted > li").length).toBe(5));
    expect(sorted(element)).toEqual(["pinned:thread-head pinned", "pinned:Thread a", "active:thread-head active", "active:Thread b", "active:Thread c"]);
    expect(element.querySelector("ul.drafts .thread-title")?.textContent).toBe("Write the docs");
    expect(element.querySelector("ul.drafts a")?.getAttribute("aria-label")).toBe("Unsent prompt: Write the docs");
    // The agent is listed under the thread that started it, folded while neither works nor shows.
    const agents = element.querySelectorAll("ul.sorted > li")[3]!.querySelector(".thread-agents-toggle");
    expect(agents?.textContent).toContain("1 agent");
    expect(agents?.getAttribute("aria-expanded")).toBe("false");
    expect(element.querySelector(".archived-head > span")?.textContent).toBe("Archived (1)");
    expect(element.querySelector(".archived-rows li")).toBeNull();
    expect(element.querySelector(".thread-empty")).toBeNull();
  });

  test("a thread action whose `when` throws is its plugin's fault, left out, and the rows still show", async () => {
    const broken: SlotItem<ThreadAction> = {
      id: "broken",
      label: () => "Broken",
      when: () => {
        throw new Error("no when");
      },
      run: () => {},
    };
    const fine: SlotItem<ThreadAction> = { id: "fine", label: () => "Fine", run: () => {} };
    const fail = vi.fn();
    const { element } = drawSidebar([thread("a", 2), thread("b", 1)], { actions: [broken, fine], fail });
    await vi.waitFor(() => expect(element.querySelectorAll("ul.sorted .thread-title").length).toBe(2));
    expect(fail).toHaveBeenCalledWith(ThreadActions, broken, expect.objectContaining({ message: "no when" }));
    // The rest of the menu is still there: a right-click opens it, in place of the browser's.
    const right = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    element.querySelector(".thread-row")!.dispatchEvent(right);
    expect(right.defaultPrevented).toBe(true);
  });

  test("shows the open thread among the folded archived, and says when nothing is listed", async () => {
    const { element, activeId } = drawSidebar([thread("old", 0, { archived: true })]);
    await vi.waitFor(() => expect(element.querySelector(".thread-empty")?.textContent).toBe("No active threads"));
    set(activeId, "old");
    await vi.waitFor(() => expect(element.querySelector(".archived-rows li .thread-title")?.textContent).toBe("Thread old"));
    expect(element.querySelector(".archived-rows li")?.getAttribute("data-section")).toBe("archived");
  });

  test("a thread dragged is marked so, the sections' names show, and all goes back as it is let go", async () => {
    const { element } = drawSidebar([thread("a", 2), thread("b", 1)]);
    await vi.waitFor(() => expect(element.querySelectorAll("ul.sorted > li").length).toBe(4));
    const row = element.querySelectorAll<HTMLElement>("ul.sorted > li")[3]!;
    // Drag and drop loads apart from the page (`createSorter`): its rows take part once it has.
    await import("../src/sortable-dnd.ts");
    const pointer = (type: string, y: number) => new PointerEvent(type, { bubbles: true, button: 0, clientX: 5, clientY: y, isPrimary: true, pointerId: 1 });
    row.querySelector(".thread-title")!.dispatchEvent(pointer("pointerdown", 5));
    document.dispatchEvent(pointer("pointermove", 30));
    await vi.waitFor(() => expect(element.querySelector(".thread-list.dragging")).not.toBeNull());
    expect(element.querySelector("ul.sorted > li.drag-source .thread-title")?.textContent).toBe("Thread b");
    await vi.waitFor(() => expect([...element.querySelectorAll(".thread-head-label")].map((label) => label.textContent)).toEqual(["Pinned", "Active"]));
    expect(element.querySelector(".thread-head-slot")?.textContent).toBe("Drop here to archive");
    document.dispatchEvent(pointer("pointerup", 30));
    await vi.waitFor(() => expect(element.querySelector(".thread-list.dragging")).toBeNull());
    expect(element.querySelector(".drag-source")).toBeNull();
    expect(element.querySelector(".thread-head-label")).toBeNull();
    expect(sorted(element)).toEqual(["pinned:thread-head pinned", "active:thread-head active", "active:Thread a", "active:Thread b"]);
  });

  test("draws again only the row whose thread changed, and ticks by the second only a running time", async () => {
    const rows = new Map<string, number>();
    const items = new Map<string, number>();
    const count = (counts: Map<string, number>, id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
    const total = (counts: Map<string, number>) => [...counts.values()].reduce((sum, each) => sum + each, 0);
    const ThreadRow = makeThreadRow(plugin);
    const CountingRow = view<SidebarRowProps>("CountingRow", (h, props) => {
      count(rows, props.session.id);
      return ThreadRow(h, { props });
    });
    const sessions = Array.from({ length: 200 }, (_, index) => thread(`t${index}`, 1_000 + index));
    const sidebar = drawSidebar(sessions, { rowPart: CountingRow, onItemDraw: (id) => count(items, id) });
    await vi.waitFor(() => expect(rows.size).toBe(200));
    /** What draws once things settle after `change`: each count, and the threads drawn. */
    const after = async (change: () => void) => {
      await drawn();
      rows.clear();
      items.clear();
      change();
      await drawn();
      const ids = [...new Set([...rows.keys(), ...items.keys()])].sort();
      return { rows: total(rows), items: total(items), drawn: ids.length > 5 ? `${ids.length} threads` : ids };
    };
    // An event appended to one thread: the list is new, and so is that thread.
    const appended = await after(() =>
      set(sidebar.list, (list) => list.map((session) => (session.id === "t100" ? { ...session, lastSeq: 2, updatedAt: 1_500 } : session))),
    );
    // A turn starts in one thread, then the clock ticks a second.
    await after(() => {
      set(sidebar.running, ["t5"]);
      set(sidebar.attention, new Map([["t5", { state: "working", label: "Working", since: 60_000 }]]));
    });
    const ticked = await after(() => set(sidebar.now, 61_000));
    // Before each row read its own, these were 598 of each (every row, about three times over) and 200 of each.
    expect(appended).toMatchObject({ rows: 1, items: 1, drawn: ["t100"] });
    expect(ticked).toMatchObject({ rows: 1, items: 1, drawn: ["t5"] });
  });
});
