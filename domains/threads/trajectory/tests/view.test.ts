// @vitest-environment happy-dom
import type { EventData, SessionEvent } from "@lemma/sessions";
import { TrajectoryActions } from "@lemma/threads";
import type { ThreadsService, TrajectoryAction } from "@lemma/threads";
import { assistant, branch, toolResult, user } from "@lemma/threads/testing";
import { get, island, registry, root, set, state } from "@lemma/web";
import type { Island, NotifyService, Slot, SlotItem, SlotsService, WebPluginContext } from "@lemma/web";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createTrajectory } from "../src/view.ts";

/**
 * A turn of a prompt, a model call that runs a tool, and the tool's run, the `n`th of the thread (from 0); with
 * `request`, the model call's request is logged too.
 */
const turn = (id: string, text: string, n: number, request = false): EventData[] => [
  { type: "turn-start", turnId: id },
  user(text, id),
  { type: "step-start", turnId: id, stepId: `${id}s` },
  ...(request
    ? [
        {
          type: "request",
          turnId: id,
          stepId: `${id}s`,
          model: "p/m",
          composition: "c",
          system: "BASE",
          contributions: [{ source: "agent", kind: "system", label: "base", chars: 4 }],
        } as EventData,
      ]
    : []),
  {
    type: "message",
    turnId: id,
    stepId: `${id}s`,
    timing: { startedAt: 3000 + n * 7000, firstTokenAt: 3200 + n * 7000, endedAt: 3800 + n * 7000 },
    message: assistant([
      { type: "text", text: `answer to ${text}` },
      { type: "toolCall", id: `${id}c`, name: "bash", arguments: { command: "ls" } },
    ]),
  },
  { ...toolResult(`${id}c`, "file.txt", { turnId: id, stepId: `${id}s` }), timing: { startedAt: 4000 + n * 7000, endedAt: 4500 + n * 7000 } } as EventData,
  { type: "step-end", turnId: id, stepId: `${id}s` },
  { type: "turn-end", turnId: id, reason: "done" },
];

const mounted: Island<unknown>[] = [];
interface MountOptions {
  readonly tab?: boolean;
  /** What other plugins add to a record's menu (`TrajectoryActions`). */
  readonly added?: readonly SlotItem<TrajectoryAction>[];
  /** Where an item that fails is recorded, once, by its id and what it threw. */
  readonly failed?: [string, string][];
}

const mount = (data: EventData[] = [...turn("t1", "first", 0), ...turn("t2", "second", 1)], options: MountOptions = {}) => {
  const events = state<readonly SessionEvent[]>(branch(...data));
  const threads = {
    branch: () => get(events),
    busy: () => false,
    activeId: () => "thread",
    blank: () => false,
    checkout: async () => true,
  } as unknown as ThreadsService;
  const notify = { report: () => {}, toast: () => {} } as unknown as NotifyService;
  const slots = {
    list: (slot: Slot<unknown>) => (slot.name === TrajectoryActions.name ? (options.added ?? []) : []),
    get: () => undefined,
    fail: (_slot: Slot<unknown>, item: SlotItem<unknown>, error: unknown) => {
      if (options.failed === undefined) throw error;
      if (!options.failed.some(([id]) => id === item.id)) options.failed.push([item.id, (error as Error).message]);
    },
  } as unknown as SlotsService;
  const plugin: Pick<WebPluginContext<unknown>, "action" | "listen"> = {
    action:
      <Args extends readonly unknown[]>(_name: string, fn: (...args: Args) => unknown) =>
      (...args: Args) =>
        void fn(...args),
    // Every target the view listens to is the window.
    listen: (target, type, listener) => {
      const window = target as Window;
      const heard = (event: Event) => void listener(event as never);
      window.addEventListener(type, heard);
      return () => window.removeEventListener(type, heard);
    },
  };
  // As the plugin makes one for a tab: in a root of its own, disposed as the tab closes.
  let close = () => {};
  const component =
    options.tab === true
      ? root((dispose) => {
          close = dispose;
          return createTrajectory({ threads, notify, slots, plugin });
        })
      : createTrajectory({ threads, notify, slots, plugin });
  /** Draws the view (again, once `hide` took it away), as a tab shown does. */
  const show = () => {
    const element = document.createElement("div");
    document.body.append(element);
    const made = island(component, {}, element) as Island<unknown>;
    mounted.push(made);
    return { element, hide: () => (made.dispose(), element.remove()) };
  };
  return { ...show(), show, events, close: () => close() };
};
afterEach(() => {
  for (const made of mounted.splice(0)) made.dispose();
  document.body.innerHTML = "";
});

const key = (target: Element, name: string, extra: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra });
  target.dispatchEvent(event);
  return event;
};
/** Waits for what `find` finds. */
const found = <T>(find: () => T | null): Promise<T> =>
  vi.waitFor(() => {
    const result = find();
    expect(result).not.toBeNull();
    return result!;
  });
const rows = (element: Element) => [...element.querySelectorAll<HTMLTableRowElement>("tbody tr[data-record]")];

describe("the trajectory view", () => {
  test("draws its toolbar, overview, table, and status bar, with the markup the stylesheet reads", async () => {
    const { element } = mount();
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    const root = element.querySelector(".trj")!;
    expect([...root.children].map((child) => child.className)).toEqual(["dt-toolbar", "trj-overview", "trj-body", "dt-status"]);
    expect(element.querySelector("th.trj-c-tok.dt-num button.trj-sort-button")?.textContent).toBe("Tokens");
    // A group row opens each turn, then its records.
    const groups = [...element.querySelectorAll("tr.trj-group")];
    expect(groups.map((group) => group.querySelector(".trj-group-label")?.textContent)).toEqual(["Turn 1", "Turn 2"]);
    expect(groups[0]!.querySelector(".trj-group-meta")?.textContent).toBe("3 records · 1 requests · 6.0s");
    const tool = element.querySelector('tr[data-kind="tool"]')!;
    expect(tool.getAttribute("data-error")).toBe("false");
    expect(tool.getAttribute("data-selected")).toBe("false");
    expect(tool.querySelector(".trj-call-args")?.textContent).toBe(' {"command":"ls"}');
    expect(element.querySelectorAll(".trj-span").length).toBeGreaterThan(0);
    expect(element.querySelector(".dt-status span")?.textContent).toBe("6 / 6 records");
    // A turn's button closes it, and opens it again.
    groups[0]!.querySelector("button")!.click();
    await vi.waitFor(() => expect(rows(element).length).toBe(3));
    expect(groups[0]!.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
  });

  test("opens a record's details on a click, moves with the arrows, and closes on Escape", async () => {
    const { element } = mount();
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    rows(element)[1]!.click();
    const details = await found(() => element.querySelector("aside.trj-details")!);
    expect(details.querySelector(".trj-details-kind")?.textContent).toBe("model");
    expect([...details.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(["Summary", "Pipeline", "Preview", "Raw", "Timing"]);
    expect(element.querySelector("table")?.classList.contains("compact")).toBe(true);
    expect(rows(element)[1]!.getAttribute("aria-selected")).toBe("true");
    key(rows(element)[1]!, "ArrowDown");
    await vi.waitFor(() => expect(element.querySelector(".trj-details .trj-mono")?.textContent).toBe("bash"));
    expect(document.activeElement).toBe(rows(element)[2]);
    expect(key(rows(element)[2]!, "Escape").defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(element.querySelector("aside.trj-details")).toBeNull());
  });

  test("moves the selection with ↑ and ↓ from a details tab, the focus going to the tab shown for the next record", async () => {
    const { element } = mount();
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    rows(element)[1]!.click();
    const pipeline = await found(() => element.querySelector<HTMLElement>('.trj-details [data-tab="pipeline"]'));
    pipeline.click();
    await vi.waitFor(() => expect(pipeline.getAttribute("aria-selected")).toBe("true"));
    pipeline.focus();
    key(pipeline, "ArrowDown");
    // The tool run's tabs are drawn anew, keeping the tab shown, and that tab takes the focus.
    await vi.waitFor(() => expect(element.querySelector(".trj-details .trj-mono")?.textContent).toBe("bash"));
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("data-tab")).toBe("pipeline"));
    expect(document.activeElement).not.toBe(pipeline);
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
    // ← and → move between the tabs.
    key(document.activeElement!, "ArrowRight");
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("data-tab")).toBe("payload"));
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-selected")).toBe("true"));
  });

  test("filters the rows, and clears a filter nothing matches", async () => {
    const { element } = mount();
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    const input = element.querySelector<HTMLInputElement>(".dt-filter input")!;
    input.value = "tool:bash";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(rows(element).length).toBe(2));
    input.value = "tool:none";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const clear = await found(() => element.querySelector<HTMLButtonElement>(".trj-no-match button")!);
    clear.click();
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    expect(input.value).toBe("");
  });

  test("opens a record's menu on a right click, and closes it with Escape", async () => {
    const { element } = mount();
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    const tool = element.querySelector('tr[data-kind="tool"]')!;
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
    tool.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const menu = await found(() => element.querySelector<HTMLElement>(".trj-menu")!);
    expect([...menu.querySelectorAll("[role=menuitem]")].map((item) => item.textContent)).toEqual([
      "Copy payload",
      "Copy result",
      "Copy as JSON",
      "Filter: tool:bash",
      "Filter: turn:1",
      "Branch from here",
    ]);
    expect(menu.querySelectorAll(".menu-sep").length).toBe(2);
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Copy payload"));
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement?.textContent).toBe("Copy result");
    key(document.activeElement!, "Escape");
    await vi.waitFor(() => expect(element.querySelector(".trj-menu")).toBeNull());
  });

  test("leaves out another plugin's item whose `when` throws, and blames one whose run throws", async () => {
    const failed: [string, string][] = [];
    const thrower = (message: string) => () => {
      throw new Error(message);
    };
    const added = [
      { id: "test.when", label: "Broken when", when: thrower("no when"), run: () => {} },
      { id: "test.run", label: "Broken run", run: thrower("no run") },
    ];
    const { element } = mount(undefined, { added, failed });
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    element.querySelector('tr[data-kind="tool"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    const menu = await found(() => element.querySelector<HTMLElement>(".trj-menu")!);
    const items = [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")];
    expect(items.map((item) => item.textContent).slice(-2)).toEqual(["Branch from here", "Broken run"]);
    await vi.waitFor(() => expect(failed).toEqual([["test.when", "no when"]]));
    items.at(-1)!.click();
    await vi.waitFor(() =>
      expect(failed).toEqual([
        ["test.when", "no when"],
        ["test.run", "no run"],
      ]),
    );
    await vi.waitFor(() => expect(element.querySelector(".trj-menu")).toBeNull());
  });

  test("draws the rows an appended event adds", async () => {
    const { element, events } = mount();
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    set(events, branch(...turn("t1", "first", 0), ...turn("t2", "second", 1), ...turn("t3", "third", 2)));
    await vi.waitFor(() => expect(rows(element).length).toBe(9));
    expect(element.querySelector(".dt-status span")?.textContent).toBe("9 / 9 records");
  });

  test("draws every column when it has the room, and opens a record's request from its initiator", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    try {
      const { element } = mount(turn("t1", "first", 0, true));
      await vi.waitFor(() => expect(element.querySelectorAll("thead th").length).toBe(7));
      expect([...element.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual([
        "Name",
        "Status",
        "Type",
        "Initiator",
        "Tokens",
        "Time",
        "Waterfall",
      ]);
      const model = element.querySelector('tr[data-kind="assistant"]')!;
      expect(model.querySelectorAll("td").length).toBe(7);
      model.querySelector<HTMLButtonElement>(".trj-link-cell")!.click();
      const details = await found(() => element.querySelector("aside.trj-details"));
      // The button's click is its own: the request shows, and the row is not selected.
      expect(details.querySelector(".trj-details-kind")?.textContent).toBe("request");
      expect([...details.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual([
        "Summary",
        "Pipeline",
        "System Prompt",
        "Tools",
        "Diff",
        "Usage",
        "Timing",
      ]);
      expect(model.getAttribute("data-selected")).toBe("false");
      // With the details open the table keeps its names only.
      expect(element.querySelectorAll("thead th").length).toBe(1);
    } finally {
      width.mockRestore();
    }
  });

  test("keeps its selection and filter while it is not drawn, as a tab another tab hides", async () => {
    const { element, hide, show } = mount();
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    const input = element.querySelector<HTMLInputElement>(".dt-filter input")!;
    input.value = "tool:bash";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(rows(element).length).toBe(2));
    rows(element)[1]!.click();
    await found(() => element.querySelector("aside.trj-details"));
    hide();
    const again = show().element;
    await vi.waitFor(() => expect(rows(again).length).toBe(2));
    expect(again.querySelector<HTMLInputElement>(".dt-filter input")?.value).toBe("tool:bash");
    expect(rows(again)[1]!.getAttribute("aria-selected")).toBe("true");
    expect(again.querySelector("aside.trj-details .trj-mono")?.textContent).toBe("bash");
  });
});

describe("the trajectory's own state", () => {
  const nodes = () => registry.getNodes().size;
  /** A tab's trace shown, then hidden. */
  const showAndHide = async (tab: ReturnType<typeof mount>, element = tab.element, hide = tab.hide) => {
    await vi.waitFor(() => expect(rows(element).length).toBe(6));
    hide();
  };

  test("goes with what each showing made when it is hidden, and with its tab when the tab closes", async () => {
    // Once first, for what any trace makes the first time (the page's own states).
    const first = mount(undefined, { tab: true });
    await showAndHide(first);
    first.close();
    const tab = mount(undefined, { tab: true });
    await showAndHide(tab);
    const shown = nodes();
    for (let again = 0; again < 3; again++) {
      const { element, hide } = tab.show();
      await showAndHide(tab, element, hide);
    }
    await vi.waitFor(() => expect(nodes()).toBeLessThanOrEqual(shown));
    // Closed, the tab leaves at most its scroller's stick to the end behind (`@lemma/web/scroll`'s, kept for the page).
    const before = nodes();
    tab.close();
    const more = [mount(undefined, { tab: true }), mount(undefined, { tab: true }), mount(undefined, { tab: true })];
    for (const each of more) {
      await showAndHide(each);
      each.close();
    }
    await vi.waitFor(() => expect(nodes()).toBeLessThanOrEqual(before + more.length));
  });
});
