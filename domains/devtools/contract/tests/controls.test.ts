// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
import { get, set, state, view } from "@lemma/web";
import type { LiveH } from "@lemma/web";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Chips, FilterField, SelectableTable } from "../src/web/index.ts";

const running: Fiber.Fiber<unknown, unknown>[] = [];
const mount = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(Layer.launch(BrowserHost.mount(component as never, {} as never, element) as Layer.Layer<never>).pipe(Effect.runFork));
  return element;
};
afterEach(async () => {
  for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
  document.body.innerHTML = "";
});
const key = (target: Element, name: string) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

describe("a filter field", () => {
  test("takes what is typed, hands its input over, and clears on Escape what is in it", async () => {
    const query = state("");
    let input: HTMLInputElement | undefined;
    const Page = view("Page", (h) =>
      FilterField(h, {
        props: {
          label: "Filter",
          class: "wide",
          value: get(query),
          onInput: (value) => set(query, value),
          ref: (el) => (input = el),
          children: h.span("Address"),
        },
      }),
    );
    const element = mount(Page);
    const field = await vi.waitFor(() => element.querySelector("input")!);
    expect(input).toBe(field);
    expect(element.querySelector("label")?.className).toBe("dt-filter wide");
    expect(element.querySelector("label > span")?.textContent).toBe("Address");
    expect(field.getAttribute("aria-label")).toBe("Filter");
    expect(field.getAttribute("spellcheck")).toBe("false");
    field.value = "abc";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(get(query)).toBe("abc"));
    expect(key(field, "Escape").defaultPrevented).toBe(true);
    expect(get(query)).toBe("");
    await vi.waitFor(() => expect(field.value).toBe(""));
    expect(key(field, "Escape").defaultPrevented).toBe(false);
  });
});

describe("chips", () => {
  test("press the value's chip and change it on a click", async () => {
    const which = state<"a" | "b">("a");
    const Page = view("Page", (h) =>
      h.div.class("dt-toolbar").children(
        h.span.class("dt-sep"),
        Chips(h, {
          props: {
            options: [
              { id: "a", label: "A" },
              { id: "b", label: "B" },
            ],
            value: get(which),
            onChange: (value) => set(which, value),
          },
        }),
      ),
    );
    const element = mount(Page);
    const pressed = () => [...element.querySelectorAll<HTMLButtonElement>(".dt-toolbar > button.dt-chip")].map((chip) => chip.getAttribute("aria-pressed"));
    await vi.waitFor(() => expect(pressed()).toEqual(["true", "false"]));
    expect(element.querySelector(".dt-toolbar")!.children[0]!.className).toBe("dt-sep");
    element.querySelectorAll<HTMLButtonElement>("button.dt-chip")[1]!.click();
    expect(get(which)).toBe("b");
    await vi.waitFor(() => expect(pressed()).toEqual(["false", "true"]));
  });
});

describe("a selectable table", () => {
  const table = (rows: readonly string[], options: { readonly open?: boolean } = {}) => {
    const selected = state<string | undefined>(undefined);
    const opened: string[] = [];
    const Page = view("Page", (h) =>
      SelectableTable(h, {
        props: {
          label: "Rows",
          columns: [{ title: "Name" }, { title: "Size", class: "dt-num", width: "4em" }],
          rows,
          key: (row) => row,
          selected: get(selected),
          onSelect: (row) => set(selected, row),
          onClear: () => set(selected, undefined),
          ...(options.open === true ? { onOpen: (row: string) => void opened.push(row) } : {}),
          empty: "Nothing",
          children: (h, row, index) => [h.td(row), h.td.class("dt-num").children(h.button(`#${index()}`))],
        },
      }),
    );
    return { element: mount(Page), selected, opened };
  };

  test("draws its columns and rows, saying which is selected", async () => {
    const { element, selected } = table(["a", "b"]);
    const grid = await vi.waitFor(() => element.querySelector("table")!);
    expect(grid.className).toBe("dt-table");
    expect(grid.getAttribute("role")).toBe("grid");
    expect(grid.getAttribute("tabindex")).toBe("0");
    const heads = [...grid.querySelectorAll("th")];
    expect(heads.map((head) => head.textContent)).toEqual(["Name", "Size"]);
    expect(heads[0]!.hasAttribute("class")).toBe(false);
    expect(heads[1]!.style.width).toBe("4em");
    set(selected, "b");
    await vi.waitFor(() => expect(grid.querySelector('tr[data-key="b"]')?.getAttribute("aria-selected")).toBe("true"));
    const rows = [...grid.querySelectorAll<HTMLElement>("tbody tr")];
    expect(rows.map((row) => [row.dataset.key, row.dataset.selected, row.getAttribute("aria-selected"), row.getAttribute("tabindex")])).toEqual([
      ["a", "false", "false", "-1"],
      ["b", "true", "true", "-1"],
    ]);
    expect(rows[1]!.hasAttribute("data-row")).toBe(true);
    expect(rows[1]!.querySelector("button")?.textContent).toBe("#1");
  });

  test("shows what it is given in place of no rows, across every column", async () => {
    const { element } = table([]);
    const cell = await vi.waitFor(() => element.querySelector("tbody td")!);
    expect(cell.getAttribute("colspan")).toBe("2");
    expect(cell.className).toBe("dt-muted");
    expect(cell.textContent).toBe("Nothing");
  });

  test("selects a row clicked, clears it clicked again, and leaves a click on a control in it to that control", async () => {
    const { element, selected } = table(["a", "b"]);
    const row = (key: string) => element.querySelector<HTMLElement>(`tr[data-key="${key}"]`);
    await vi.waitFor(() => expect(row("b")).not.toBeNull());
    row("a")!.querySelector("td")!.click();
    expect(get(selected)).toBe("a");
    await vi.waitFor(() => expect(row("a")!.dataset.selected).toBe("true"));
    row("a")!.querySelector("td")!.click();
    expect(get(selected)).toBeUndefined();
    row("b")!.querySelector("button")!.click();
    expect(get(selected)).toBeUndefined();
  });

  test("opens a row clicked when it can", async () => {
    const { element, selected, opened } = table(["a"], { open: true });
    const cell = await vi.waitFor(() => element.querySelector<HTMLElement>('tr[data-key="a"] td')!);
    cell.click();
    expect(opened).toEqual(["a"]);
    expect(get(selected)).toBeUndefined();
  });

  test("keeps what a row drew while its row and its selection stay the same, with keepRows", async () => {
    type Row = { readonly id: string };
    const rows = state<readonly Row[]>([{ id: "a" }, { id: "b" }, { id: "c" }]);
    const selected = state<string | undefined>(undefined);
    const drawn: string[] = [];
    // Made once, as `keepRows` asks.
    const cells = (h: LiveH, row: Row, index: () => number) => {
      drawn.push(row.id);
      return [h.td(row.id), h.td(`#${index()}`)];
    };
    const Page = view("Page", (h) =>
      SelectableTable(h, {
        props: {
          label: "Rows",
          columns: [{ title: "Name" }, { title: "At" }],
          rows: get(rows),
          key: (row) => row.id,
          selected: get(selected),
          onSelect: (key) => set(selected, key),
          keepRows: true,
          children: cells,
        },
      }),
    );
    const element = mount(Page);
    const shown = () => [...element.querySelectorAll("tbody tr")].map((row) => row.textContent);
    await vi.waitFor(() => expect(shown()).toEqual(["a#0", "b#1", "c#2"]));
    expect(drawn).toEqual(["a", "b", "c"]);
    // The first row goes and one comes at the end: only the new one is drawn, and the others keep where they were drawn.
    drawn.length = 0;
    set(rows, (now) => [...now.slice(1), { id: "d" }]);
    await vi.waitFor(() => expect(shown()).toEqual(["b#1", "c#2", "d#2"]));
    expect(drawn).toEqual(["d"]);
    // A row selected is drawn again, and so is a row whose object changed.
    drawn.length = 0;
    set(selected, "c");
    set(rows, (now) => now.map((row) => (row.id === "b" ? { id: "b" } : row)));
    await vi.waitFor(() => expect(element.querySelector('tr[data-key="c"]')?.getAttribute("aria-selected")).toBe("true"));
    expect(drawn.sort()).toEqual(["b", "c"]);
  });

  test("answers the arrows and Escape", async () => {
    const { element, selected } = table(["a", "b"]);
    const grid = await vi.waitFor(() => element.querySelector("table")!);
    await vi.waitFor(() => expect(grid.querySelectorAll("tbody tr[data-key]").length).toBe(2));
    expect(key(grid, "ArrowDown").defaultPrevented).toBe(true);
    expect(get(selected)).toBe("a");
    await vi.waitFor(() => expect(grid.querySelector('tr[data-key="a"]')?.getAttribute("aria-selected")).toBe("true"));
    key(grid, "ArrowDown");
    expect(get(selected)).toBe("b");
    await vi.waitFor(() => expect(grid.querySelector('tr[data-key="b"]')?.getAttribute("aria-selected")).toBe("true"));
    key(grid, "Escape");
    expect(get(selected)).toBeUndefined();
  });
});
