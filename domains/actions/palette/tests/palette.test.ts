// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { ActionIds, Actions, PaletteSources } from "@lemma/actions";
import { createDialogs, Layers } from "@lemma/frame";
import type { DialogsService } from "@lemma/frame";
import { SearchListPart } from "@lemma/look";
import type { SearchListProps } from "@lemma/look";
import { Each, extendWebPlugin, get, island, pageState, providePageSlots, root, set, state, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService, WebPluginContext, WebPluginDefinition } from "@lemma/web";
import { registry } from "@lemma/web/reactive";
import palette from "../src/index.ts";

/**
 * Slots over plain atoms, which the plugin adds to and the page draws from. Given `failed`, an item that fails is
 * recorded there once and leaves its slot, as the page's slots do; without it, a failure fails the test.
 */
const fakeSlots = (failed?: [string, string][]) => {
  const atoms = new Map<string, ReturnType<typeof state<readonly SlotItem<any>[]>>>();
  const atomOf = (slot: Slot<any>) => {
    let found = atoms.get(slot.name);
    if (found === undefined) atoms.set(slot.name, (found = pageState<readonly SlotItem<any>[]>([])));
    return found;
  };
  const service = {
    list: (slot: Slot<any>) => get(atomOf(slot)),
    first: (slot: Slot<any>) => get(atomOf(slot))[0],
    add: (slot: Slot<any>, item: SlotItem<any>) => {
      set(atomOf(slot), (all) => [...all, item]);
      return () => set(atomOf(slot), (all) => all.filter((each) => each !== item));
    },
    fail: (slot: Slot<any>, item: SlotItem<any>, error: unknown) => {
      if (failed === undefined) throw error;
      // Once per item, as the page's slots report it.
      if (failed.some(([id]) => id === item.id)) return;
      failed.push([item.id, (error as Error).message]);
      set(atomOf(slot), (all) => all.filter((each) => each !== item));
    },
  } as unknown as SlotsService;
  return service;
};

/** A plain search list: its field, and a line for each row, so a test reads what the palette hands it. */
const List = view<SearchListProps>("TestSearchList", (h, props) =>
  h.div.class("test-list").children(
    h.input
      .attr("aria-label", props.fieldLabel)
      .prop("value", props.value)
      .on("input", ({ value }) => (props.onInput(value), undefined)),
    props.rows.map((row, index) =>
      row.type === "option"
        ? h.div
            .key(`o${row.index}`)
            .class("row")
            .on("click", () => (props.onPick(row.index, false), undefined))
            .children(row.content(h))
        : h.div.key(`l${index}`).class("line").children(row.label),
    ),
    h.footer(props.footer),
  ),
);

let definition: WebPluginDefinition<any, any, any> | undefined;
extendWebPlugin(palette, (found) => (definition = found));

const shown: Island<{}>[] = [];
const ends: (() => void)[] = [];
afterEach(() => {
  for (const each of shown.splice(0)) each.dispose();
  for (const end of ends.splice(0)) end();
  providePageSlots(undefined);
  document.body.innerHTML = "";
});

const start = (failed?: [string, string][]) => {
  const slots = fakeSlots(failed);
  providePageSlots(slots);
  slots.add(SearchListPart, { id: "test", component: List });
  const dialogs = root((dispose) => (ends.push(dispose), createDialogs()));
  const services = {
    client: { info: () => undefined, channel: { call: async () => [] } },
    threads: { list: () => [], running: () => [], activeId: () => undefined, select: async () => {}, newThread: async () => {} },
    workspace: { projects: () => ["/work/app"], projectName: () => "app" },
    commands: { list: () => [], run: async () => true },
    interactions: { open: () => [], state: () => ({ _tag: "Open" }), claim: () => () => {}, claimed: () => false, answer: () => {}, dismiss: () => {} },
    dialogs,
    webPlugins: { list: () => [] },
    slots,
  };
  // Of the plugin's handle, the palette uses only its timer.
  const plugin = {
    after: (ms: number, run: () => void) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  } as unknown as WebPluginContext<void>;
  root((dispose) => {
    ends.push(dispose);
    definition!.setup(services, plugin);
  });
  const Page = view("Page", (h) => h.div(Each(h, { slot: Layers })));
  const element = document.createElement("div");
  document.body.append(element);
  shown.push(island(Page, {}, element));
  return { element, slots, dialogs: dialogs as DialogsService, open: (id: string | undefined) => dialogs.open(id) };
};

/** Each option by its name and detail; each other line by its label. */
const rows = (element: Element) =>
  [...element.querySelectorAll(".row, .line")].map((row) =>
    row.classList.contains("row") ? `${row.querySelector(".palette-name")?.textContent} | ${row.querySelector(".palette-hint")?.textContent}` : row.textContent,
  );

describe("the palette", () => {
  test("lists the actions while open, finds projects as typed, and opens afresh", async () => {
    const { element, open } = start();
    expect(element.querySelector(".test-list")).toBeNull();
    open("palette");
    await vi.waitFor(() => expect(rows(element)).toEqual(["Thread: Search threads | "]));
    expect(element.querySelector("footer")?.textContent).toContain("↵ open");
    const field = element.querySelector("input")!;
    field.value = "app";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(rows(element)).toEqual(["app | /work/app"]));
    open(undefined);
    await vi.waitFor(() => expect(element.querySelector(".test-list")).toBeNull());
    open("palette");
    await vi.waitFor(() => expect(element.querySelector("input")?.value).toBe(""));
    expect(rows(element)).toEqual(["Thread: Search threads | "]);
  });

  test("leaves no state of an opening behind once it closes", async () => {
    const { element, open } = start();
    /** Opens it, types a letter (too few to search), and closes it again. */
    const cycle = async () => {
      open("palette");
      await vi.waitFor(() => expect(element.querySelector("input")).not.toBeNull());
      const field = element.querySelector("input")!;
      field.value = "a";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await vi.waitFor(() => expect(rows(element)).toContain("app | /work/app"));
      open(undefined);
      await vi.waitFor(() => expect(element.querySelector(".test-list")).toBeNull());
    };
    await cycle();
    const before = registry.getNodes().size;
    for (let opening = 0; opening < 20; opening++) await cycle();
    expect(registry.getNodes().size - before).toBeLessThan(5);
  });

  test("its keys open it afresh at their page, while it shows too, and Escape there closes it", async () => {
    const { element, slots, dialogs } = start();
    const searchThreads = () =>
      slots
        .list(Actions)
        .find((action) => action.id === ActionIds.searchThreads)!
        .run();
    searchThreads();
    await vi.waitFor(() => expect(element.querySelector("input")?.getAttribute("aria-label")).toBe("Filter Threads"));
    const field = element.querySelector("input")!;
    field.value = "app";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector("input")?.value).toBe("app"));
    const before = dialogs.state();
    // At once, as an opening of its own: no closing first, and nothing typed carried over.
    searchThreads();
    expect(dialogs.state()).not.toBe(before);
    expect(dialogs.current()).toBe("palette");
    await vi.waitFor(() => expect(element.querySelector("input")?.value).toBe(""));
    expect(element.querySelector("input")?.getAttribute("aria-label")).toBe("Filter Threads");
    expect(element.querySelector("footer")?.textContent).toContain("esc close");
  });

  test("lists the rest when another plugin's action or source throws, and blames that plugin", async () => {
    const failed: [string, string][] = [];
    const { element, slots, open } = start(failed);
    const thrower = (message: string) => () => {
      throw new Error(message);
    };
    slots.add(Actions, { id: "test.when", title: "Broken when", when: thrower("no when"), run: () => {} });
    slots.add(Actions, { id: "test.run", title: "Broken run", run: thrower("no run") });
    slots.add(PaletteSources, { id: "test.items", order: 1, label: "broken", items: thrower("no items") });
    open("palette");
    await vi.waitFor(() => expect(rows(element)).toEqual(["Thread: Search threads | ", "Broken run | "]));
    await vi.waitFor(() =>
      expect([...failed].sort()).toEqual([
        ["test.items", "no items"],
        ["test.when", "no when"],
      ]),
    );
    const broken = [...element.querySelectorAll<HTMLElement>(".row")].find((row) => row.textContent?.includes("Broken run"));
    broken!.click();
    await vi.waitFor(() => expect(failed).toContainEqual(["test.run", "no run"]));
    open("palette");
    await vi.waitFor(() => expect(rows(element)).toEqual(["Thread: Search threads | "]));
  });
});
