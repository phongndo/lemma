// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { modalShown } from "@lemma/frame";
import { afterDraw, get, island, pageState, providePageSlots, set, state, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService } from "@lemma/web";
import { CodeBlocks, ConfigFormPart, DialogPart, IconPart, MarkdownPart, MenuItemPart, PopoverPart, SearchListPart, TogglePart } from "@lemma/look";
import { Dialog, Icon, Markdown, MenuItem, Popover, SearchList, ConfigForm } from "@lemma/look";
import type { CodeBlockRenderer, ConfigFormProps, SearchListRow } from "@lemma/look";
import {
  ConfigForm as KitConfigForm,
  CopyButton as KitCopyButton,
  Dialog as KitDialog,
  DefaultIcon,
  Markdown as KitMarkdown,
  MenuItem as KitMenuItem,
  Popover as KitPopover,
  SearchList as KitSearchList,
  SvgDrop as KitSvgDrop,
  Toggle,
} from "../src/defaults.ts";
import { CopyIdle, copyMoved } from "../src/components/copy-button.ts";
import { DropIdle, dropMoved } from "../src/components/picture.ts";
import { MenuClosed, menuMoved } from "../src/components/popover.ts";

/** Slots over plain atoms, holding the kit's parts: what drawing reads of the page's. */
const pageSlots = (
  fail: (slot: Slot<any>, item: SlotItem<any>, error: unknown) => void = (_slot, _item, error) => {
    throw error;
  },
) => {
  const items = new Map<string, ReturnType<typeof state<readonly SlotItem<any>[]>>>();
  const atomOf = (slot: Slot<any>) => {
    let found = items.get(slot.name);
    if (found === undefined) items.set(slot.name, (found = pageState<readonly SlotItem<any>[]>([])));
    return found;
  };
  const service = {
    list: (slot: Slot<any>) => get(atomOf(slot)),
    first: (slot: Slot<any>) => get(atomOf(slot))[0],
    fail,
  } as unknown as SlotsService;
  const put = <T>(slot: Slot<T>, next: readonly SlotItem<T>[]) => set(atomOf(slot), next);
  const part = (slot: Slot<any>, component: unknown) => put(slot, [{ id: `kit.${slot.name}`, component }]);
  part(IconPart, DefaultIcon);
  part(DialogPart, KitDialog);
  part(PopoverPart, KitPopover);
  part(MenuItemPart, KitMenuItem);
  part(SearchListPart, KitSearchList);
  part(MarkdownPart, KitMarkdown);
  part(TogglePart, Toggle);
  part(ConfigFormPart, KitConfigForm);
  return { service, put };
};

const drawn: Island<any>[] = [];
const mount = <P>(component: unknown, props: P) => {
  const element = document.createElement("div");
  document.body.append(element);
  const made = island(component, props, element);
  drawn.push(made);
  return { element, made };
};
afterEach(async () => {
  for (const made of drawn.splice(0)) made.dispose();
  await vi.waitFor(() => expect(document.querySelector("[data-portal]")).toBeNull());
  document.body.innerHTML = "";
  providePageSlots(undefined);
});
const key = (target: EventTarget, key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};

describe("icons", () => {
  test("the default icon is the stroke svg, with its class and a filled star", async () => {
    const { element } = mount(DefaultIcon, { name: "star", class: "big", filled: true });
    await vi.waitFor(() => expect(element.querySelector("svg")).not.toBeNull());
    const svg = element.querySelector("svg")!;
    expect(svg.getAttribute("class")).toBe("icon big");
    expect(svg.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(svg.getAttribute("stroke-width")).toBe("1.5");
    expect(svg.querySelector("path")?.getAttribute("fill")).toBe("currentColor");
  });
});

describe("dialog", () => {
  test("draws at the body's end with its title's icon and its close button, and Escape and the backdrop close it", async () => {
    providePageSlots(pageSlots().service);
    const closed: string[] = [];
    const Host = view("Host", (h) =>
      Dialog(h, {
        title: h.span(Icon(h, { name: "key" }), "Keys"),
        onClose: () => closed.push("closed"),
        children: h.p("body"),
      }),
    );
    mount(Host, {});
    const panel = () => document.querySelector<HTMLElement>("[data-portal] .backdrop > .dialog");
    await vi.waitFor(() => expect(panel()?.querySelectorAll("svg").length).toBe(2));
    expect(panel()!.querySelector(".dialog-head h2")?.textContent).toBe("Keys");
    expect(panel()!.querySelector(".dialog-body > p")?.textContent).toBe("body");
    expect(key(panel()!, "Escape").defaultPrevented).toBe(true);
    document.querySelector(".backdrop")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    panel()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(closed).toEqual(["closed", "closed"]);
  });

  test("holds back the page's keys while it shows, and the search list too, whoever opened them", async () => {
    providePageSlots(pageSlots().service);
    const shown = state<"none" | "dialog" | "list">("none");
    const Host = view("Host", (h) =>
      get(shown) === "dialog"
        ? Dialog(h, { label: "Add a server", children: h.input.attr("aria-label", "Name") })
        : get(shown) === "list"
          ? SearchList(h, {
              value: "",
              onInput: () => {},
              fieldLabel: "Find",
              rows: [],
              active: 0,
              onActive: () => {},
              onPick: () => {},
              onSubmit: () => {},
              onEscape: () => {},
              onClose: () => {},
            })
          : null,
    );
    mount(Host, {});
    expect(modalShown()).toBe(false);
    set(shown, "dialog");
    await vi.waitFor(() => expect(document.querySelector("[data-portal] .dialog")).not.toBeNull());
    expect(modalShown()).toBe(true);
    set(shown, "list");
    await vi.waitFor(() => expect(document.querySelector("[data-portal] .palette")).not.toBeNull());
    expect(document.querySelector("[data-portal] .dialog")).toBeNull();
    expect(modalShown()).toBe(true);
    set(shown, "none");
    await vi.waitFor(() => expect(document.querySelector("[data-portal] .palette")).toBeNull());
    expect(modalShown()).toBe(false);
  });
});

describe("focus", () => {
  test("a dialog takes the focus as it opens and gives it back as it closes", async () => {
    providePageSlots(pageSlots().service);
    const before = document.createElement("button");
    document.body.append(before);
    before.focus();
    const open = state(true);
    const Host = view("Host", (h) => (get(open) ? Dialog(h, { label: "Ask", children: h.input.attr("aria-label", "Answer") }) : h.p("closed")));
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Answer"));
    set(open, false);
    await vi.waitFor(() => expect(element.textContent).toBe("closed"));
    await vi.waitFor(() => expect(document.activeElement).toBe(before));
  });

  test("Tab and Shift+Tab go round a dialog's controls, from the panel itself too", async () => {
    providePageSlots(pageSlots().service);
    const Host = view("Host", (h) =>
      Dialog(h, { label: "Ask", children: [h.input.attr("aria-label", "First"), h.button.attr("aria-label", "Last").children("OK")] }),
    );
    mount(Host, {});
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("First"));
    const panel = document.querySelector<HTMLElement>("[data-portal] .dialog")!;
    const named = () => document.activeElement?.getAttribute("aria-label");
    expect(key(document.activeElement!, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(named()).toBe("Last");
    expect(key(document.activeElement!, "Tab").defaultPrevented).toBe(true);
    expect(named()).toBe("First");
    // Focus on the panel (a click on its text puts it there): Shift+Tab goes to its last control, not behind it.
    panel.focus();
    expect(key(panel, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(named()).toBe("Last");
    panel.focus();
    expect(key(panel, "Tab").defaultPrevented).toBe(true);
    expect(named()).toBe("First");
  });

  test("a dialog that replaces another, as the next of two questions does, gives the focus back to what had it before the first", async () => {
    providePageSlots(pageSlots().service);
    const before = document.createElement("button");
    document.body.append(before);
    before.focus();
    const queue = state<readonly string[]>(["1", "2"]);
    const Host = view("Host", (h) => {
      const id = get(queue)[0];
      return id === undefined
        ? h.p("closed")
        : Dialog(h, { label: `Question ${id}`, children: h.button.attr("aria-label", `Answer ${id}`).children("OK") }, { key: id });
    });
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Answer 1"));
    set(queue, ["2"]);
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Answer 2"));
    set(queue, []);
    await vi.waitFor(() => expect(element.textContent).toBe("closed"));
    await vi.waitFor(() => expect(document.activeElement).toBe(before));
  });

  test("a search list that replaces a dialog gives the focus back to what had it before the dialog", async () => {
    providePageSlots(pageSlots().service);
    const before = document.createElement("button");
    document.body.append(before);
    before.focus();
    const showing = state<"dialog" | "list" | undefined>("dialog");
    const Host = view("Host", (h) => {
      const shown = get(showing);
      if (shown === "dialog") return Dialog(h, { label: "Ask", children: h.button.attr("aria-label", "Answer").children("OK") });
      if (shown === "list") {
        return SearchList(h, {
          value: "",
          onInput: () => {},
          fieldLabel: "Find",
          rows: [],
          active: 0,
          onActive: () => {},
          onPick: () => {},
          onSubmit: () => {},
          onEscape: () => {},
          onClose: () => {},
        });
      }
      return h.p("closed");
    });
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Answer"));
    set(showing, "list");
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Find"));
    set(showing, undefined);
    await vi.waitFor(() => expect(element.textContent).toBe("closed"));
    await vi.waitFor(() => expect(document.activeElement).toBe(before));
  });

  test("a popover focuses its menu as it opens, and Escape gives the focus back to its trigger", async () => {
    providePageSlots(pageSlots().service);
    const Host = view("Host", (h) =>
      Popover(h, { label: "More", trigger: "⋯", children: (h, close) => MenuItem(h, { label: "Rename", close, run: () => {} }) }),
    );
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(element.querySelector("button")).not.toBeNull());
    const trigger = element.querySelector("button")!;
    trigger.focus();
    trigger.click();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("menu"));
    key(document.activeElement!, "Escape");
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    await vi.waitFor(() => expect(document.querySelector("[data-portal]")).toBeNull());
  });
});

describe("search list", () => {
  test("draws its rows with their icons, follows the active option, and takes the keys through its field", async () => {
    providePageSlots(pageSlots().service);
    const active = state(0);
    const picked: number[] = [];
    const rows: SearchListRow[] = [
      { type: "heading", label: "Files" },
      { type: "option", index: 0, content: (h) => [Icon(h, { name: "file" }), "a.ts"] },
      { type: "option", index: 1, content: (h) => [Icon(h, { name: "file" }), "b.ts"] },
    ];
    const Host = view("Host", (h) =>
      SearchList(h, {
        lead: Icon(h, { name: "search" }),
        value: "",
        onInput: () => {},
        fieldLabel: "Find",
        rows,
        active: get(active),
        onActive: (index) => set(active, index),
        onPick: (index) => void picked.push(index),
        onSubmit: () => {},
        onEscape: () => {},
        onClose: () => {},
      }),
    );
    mount(Host, {});
    const row = (index: number) => document.querySelector<HTMLElement>(`[data-portal] .palette-row[data-index="${index}"]`);
    await vi.waitFor(() => expect(row(1)).not.toBeNull());
    expect(document.querySelectorAll("[data-portal] svg").length).toBe(3);
    const field = document.querySelector<HTMLInputElement>("[data-portal] .palette-input input")!;
    expect(document.activeElement).toBe(field);
    expect(key(field, "ArrowDown").defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(row(1)!.dataset.active).toBe("true"));
    expect(field.getAttribute("aria-activedescendant")).toBe(row(1)!.id);
    row(0)!.click();
    expect(picked).toEqual([0]);
  });
});

describe("search list drawing", () => {
  test("an arrow key draws again only the two options whose activeness changed", async () => {
    providePageSlots(pageSlots().service);
    const active = state(0);
    const draws = new Map<number, number>();
    const rows: SearchListRow[] = Array.from({ length: 50 }, (_, index) => ({
      type: "option",
      index,
      content: (h) => {
        draws.set(index, (draws.get(index) ?? 0) + 1);
        return h.span(`Option ${index}`);
      },
    }));
    // As the palette hands them: its rows kept, its handlers made anew on each draw.
    const Host = view("Host", (h) =>
      SearchList(h, {
        value: "",
        onInput: () => {},
        fieldLabel: "Find",
        rows,
        active: get(active),
        onActive: (index) => set(active, index),
        onPick: () => {},
        onSubmit: () => {},
        onEscape: () => {},
        onClose: () => {},
      }),
    );
    mount(Host, {});
    await vi.waitFor(() => expect(draws.size).toBe(50));
    draws.clear();
    const field = document.querySelector<HTMLInputElement>("[data-portal] .palette-input input")!;
    key(field, "ArrowDown");
    await vi.waitFor(() => expect(document.querySelector('[data-portal] .palette-row[data-index="1"]')?.getAttribute("data-active")).toBe("true"));
    // The draws the key set off are done: Effect UI draws in microtasks, before the next frame.
    await new Promise<void>((resolve) => afterDraw(resolve));
    expect([...draws.keys()].sort((a, b) => a - b)).toEqual([0, 1]);
  });
});

describe("search list scrolling", () => {
  test("keeps the active option in view, in rows that arrive with it", async () => {
    providePageSlots(pageSlots().service);
    const scrolled: string[] = [];
    const spy = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push(this.getAttribute("data-index") ?? "");
    });
    const option = (index: number): SearchListRow => ({ type: "option", index, content: () => `row ${index}` });
    const rows = state<readonly SearchListRow[]>([]);
    const active = state(0);
    const Host = view("Host", (h) =>
      SearchList(h, {
        value: "",
        onInput: () => {},
        fieldLabel: "Find",
        rows: get(rows),
        active: get(active),
        onActive: () => {},
        onPick: () => {},
        onSubmit: () => {},
        onEscape: () => {},
        onClose: () => {},
      }),
    );
    mount(Host, {});
    await vi.waitFor(() => expect(document.querySelector("[data-portal] input")).not.toBeNull());
    set(rows, [option(0), option(1)]);
    await vi.waitFor(() => expect(scrolled).toContain("0"));
    set(rows, [option(0), option(1), option(2), option(3)]);
    set(active, 3);
    await vi.waitFor(() => expect(scrolled).toContain("3"));
    spy.mockRestore();
  });

  test("leaves no frame waiting once it is gone", async () => {
    providePageSlots(pageSlots().service);
    // Frames that never come: what is asked for stays waiting unless it is cancelled.
    const waiting = new Set<number>();
    let frames = 0;
    const requested = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => {
      waiting.add(++frames);
      return frames;
    });
    const cancelled = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => void waiting.delete(id));
    const Host = view("Host", (h) =>
      SearchList(h, {
        value: "",
        onInput: () => {},
        fieldLabel: "Find",
        rows: [{ type: "option", index: 0, content: () => "row 0" }],
        active: 0,
        onActive: () => {},
        onPick: () => {},
        onSubmit: () => {},
        onEscape: () => {},
        onClose: () => {},
      }),
    );
    const { made } = mount(Host, {});
    await vi.waitFor(() => expect(document.querySelector("[data-portal] .palette-row")).not.toBeNull());
    made.dispose();
    await vi.waitFor(() => expect(document.querySelector("[data-portal]")).toBeNull());
    requested.mockRestore();
    cancelled.mockRestore();
    expect([...waiting]).toEqual([]);
  });
});

describe("popover", () => {
  test("opens its menu at the body's end, closes as an item is picked, and opens and closes from its controller", async () => {
    providePageSlots(pageSlots().service);
    const ran: string[] = [];
    let handle: { readonly open: () => void; readonly close: () => void } | undefined;
    const Host = view("Host", (h) =>
      Popover(h, {
        label: "More",
        trigger: Icon(h, { name: "more" }),
        controller: (given) => (handle = given),
        children: (h, close) => [
          MenuItem(h, { label: "Rename", icon: "pencil", close, run: () => void ran.push("rename") }, { key: "rename" }),
          MenuItem(h, { label: "Delete", icon: "trash", close, run: () => void ran.push("delete") }, { key: "delete" }),
        ],
      }),
    );
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(element.querySelector("button[aria-haspopup=menu] svg")).not.toBeNull());
    const trigger = element.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!;
    expect(trigger.getAttribute("data-tip")).toBe("More");
    trigger.click();
    const items = () => [...document.querySelectorAll<HTMLElement>("[data-portal] .popover [role=menuitem]")];
    await vi.waitFor(() => expect(items().map((item) => item.textContent)).toEqual(["Rename", "Delete"]));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    // Once drawn, the menu takes the focus and marks its first item active.
    await vi.waitFor(() => expect(items()[0]!.dataset.active).toBe("true"));
    key(document.querySelector("[data-portal] .popover")!, "ArrowDown");
    expect(items()[1]!.dataset.active).toBe("true");
    items()[1]!.click();
    expect(ran).toEqual(["delete"]);
    await vi.waitFor(() => expect(document.querySelector("[data-portal]")).toBeNull());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    handle!.open();
    await vi.waitFor(() => expect(items().length).toBe(2));
    handle!.close();
    await vi.waitFor(() => expect(document.querySelector("[data-portal]")).toBeNull());
  });

  test("opening one menu from the keys closes the other, and closing it gives the focus back to what had it before both", async () => {
    providePageSlots(pageSlots().service);
    const handles: Record<string, { readonly open: () => void; readonly close: () => void }> = {};
    const Host = view("Host", (h) =>
      h.div(
        h.textarea.attr("aria-label", "Composer"),
        ...["Model", "Thinking"].map((label) =>
          Popover(
            h,
            {
              label,
              trigger: label,
              controller: (given) => (handles[label] = given),
              children: (h, close) => MenuItem(h, { label: `${label} item`, close, run: () => {} }),
            },
            { key: label },
          ),
        ),
      ),
    );
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(handles.Thinking).toBeDefined());
    const composer = element.querySelector("textarea")!;
    const trigger = (label: string) => element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const menus = () => [...document.querySelectorAll<HTMLElement>("[data-portal] .popover")].map((menu) => menu.textContent);
    composer.focus();
    handles.Model!.open();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Model item"));
    handles.Thinking!.open();
    await vi.waitFor(() => expect(menus()).toEqual(["Thinking item"]));
    expect(trigger("Model").getAttribute("aria-expanded")).toBe("false");
    expect(trigger("Thinking").getAttribute("aria-expanded")).toBe("true");
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Thinking item"));
    key(document.activeElement!, "Escape");
    await vi.waitFor(() => expect(menus()).toEqual([]));
    expect(document.activeElement).toBe(composer);
  });
});

describe("a menu's state", () => {
  test("is one menu at a time: opening one replaces whichever is open, and closing names its menu", () => {
    const composer = document.createElement("textarea");
    const model = menuMoved(MenuClosed, { _tag: "Opened", id: "model", from: "keys", focused: composer, inOpen: false });
    expect(model).toEqual({ _tag: "Open", id: "model", from: "keys", restoreTo: composer });
    const item = document.createElement("div");
    // Opened from within the open menu: focus goes back to where that menu's would.
    const thinking = menuMoved(model, { _tag: "Opened", id: "thinking", from: "keys", focused: item, inOpen: true });
    expect(thinking).toEqual({ _tag: "Open", id: "thinking", from: "keys", restoreTo: composer });
    expect(menuMoved(thinking, { _tag: "Opened", id: "more", from: "pointer", focused: item, inOpen: false })).toMatchObject({ restoreTo: item });
    expect(menuMoved(thinking, { _tag: "Closed", id: "model" })).toBe(thinking);
    expect(menuMoved(thinking, { _tag: "Closed", id: "thinking" })).toEqual(MenuClosed);
    expect(menuMoved(MenuClosed, { _tag: "Closed", id: "thinking" })).toEqual(MenuClosed);
  });
});

describe("markdown", () => {
  test("keeps the DOM of earlier blocks while text streams, and draws code through the first renderer that takes it", async () => {
    const slots = pageSlots();
    providePageSlots(slots.service);
    const text = state("First paragraph.\n\n");
    const Host = view("Host", (h) => Markdown(h, { text: get(text), streaming: true }));
    const { element } = mount(Host, {});
    // Under happy-dom the sanitizer drops the paragraphs' tags, so the blocks are text.
    await vi.waitFor(() => expect(element.querySelector(".md")?.textContent).toContain("First paragraph."));
    const first = element.querySelector(".md")!.firstChild;
    set(text, "First paragraph.\n\nSecond one.\n\n```ts\nlet x = 1\n```\n");
    await vi.waitFor(() => expect(element.querySelector(".md .code-block code")?.textContent).toBe("let x = 1"));
    expect(element.querySelector(".md")!.firstChild).toBe(first);
    // The copy button's icon is the icon part, drawn into the plain DOM.
    await vi.waitFor(() => expect(element.querySelector(".copy-code svg.icon")).not.toBeNull());
    expect(element.querySelector(".copy-code")?.getAttribute("aria-label")).toBe("Copy code");
    const renderer: CodeBlockRenderer = {
      match: (lang) => lang === "ts",
      render: (block, target) => void target.append(Object.assign(document.createElement("b"), { textContent: block.code.toUpperCase() })),
    };
    slots.put(CodeBlocks, [{ id: "upper", ...renderer }]);
    await vi.waitFor(() => expect(element.querySelector(".md .code-render b")?.textContent).toBe("LET X = 1"));
  });
});

describe("markdown's renderers", () => {
  test("one whose match throws is its plugin's fault, and the code shows through the next", async () => {
    const failed: [Slot<any>, SlotItem<any>, unknown][] = [];
    const slots = pageSlots((slot, item, error) => void failed.push([slot, item, error]));
    providePageSlots(slots.service);
    const broken: SlotItem<CodeBlockRenderer> = {
      id: "broken",
      match: () => {
        throw new Error("no match");
      },
      render: () => {},
    };
    const upper: SlotItem<CodeBlockRenderer> = {
      id: "upper",
      match: (lang) => lang === "ts",
      render: (block, target) => void target.append(Object.assign(document.createElement("b"), { textContent: block.code.toUpperCase() })),
    };
    slots.put(CodeBlocks, [broken, upper]);
    const Host = view("Host", (h) => Markdown(h, { text: "```ts\nlet x = 1\n```\n" }));
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(element.querySelector(".md .code-render b")?.textContent).toBe("LET X = 1"));
    await vi.waitFor(() => expect(failed.map(([slot, item]) => [slot, item])).toEqual([[CodeBlocks, broken]]));
    expect((failed[0]![2] as Error).message).toBe("no match");
  });
});

describe("config form", () => {
  const fields: ConfigFormProps["fields"] = [
    { key: "count", title: "Count", type: "integer", secret: false } as ConfigFormProps["fields"][number],
    { key: "on", title: "On", type: "boolean", secret: false } as ConfigFormProps["fields"][number],
  ];

  test("keeps what is typed until the value changes, says why a value is refused, and shows a value set again", async () => {
    providePageSlots(pageSlots().service);
    const config = state<ConfigFormProps["config"]>({ values: {}, secretsSet: [] });
    const file = state("a.jsonc");
    const Host = view("Host", (h) =>
      ConfigForm(h, {
        fields,
        config: get(config),
        file: get(file),
        onSave: async (values) => set(config, (now) => ({ values: { ...now!.values, ...values }, secretsSet: [] })),
      }),
    );
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(element.querySelector("#config-count")).not.toBeNull());
    expect(element.querySelector(".config-field button.switch")).not.toBeNull();
    const input = element.querySelector<HTMLInputElement>("#config-count")!;
    const redraw = async (name: string) => {
      set(file, name);
      await vi.waitFor(() => expect(element.querySelector(".config-note")?.textContent).toBe(`Saved to ${name}.`));
    };
    input.value = "1.5";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await redraw("b.jsonc");
    expect(element.querySelector("#config-count")).toBe(input);
    expect(input.value).toBe("1.5");
    input.dispatchEvent(new Event("blur"));
    await vi.waitFor(() => expect(element.querySelector(".config-error")?.textContent ?? "").not.toBe(""));
    expect(input.value).toBe("1.5");
    input.value = "5";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("blur"));
    await vi.waitFor(() => expect(get(config)?.values).toEqual({ count: 5 }));
    await vi.waitFor(() => expect(element.querySelector(".config-error")).toBeNull());
    expect(input.value).toBe("5");
    // Unset elsewhere (a Reset): the field shows the value, not what was once typed over the same one.
    set(config, { values: {}, secretsSet: [] });
    await vi.waitFor(() => expect(input.value).toBe(""));
    await redraw("c.jsonc");
    expect(input.value).toBe("");
  });
});

describe("config form while it saves", () => {
  const fields: ConfigFormProps["fields"] = [
    { key: "count", title: "Count", type: "integer", secret: false } as ConfigFormProps["fields"][number],
    { key: "on", title: "On", type: "boolean", secret: false } as ConfigFormProps["fields"][number],
    { key: "mode", title: "Mode", type: "enum", secret: false, optional: true, options: ["a", "b"] },
  ];

  test("keeps its controls enabled, so focus stays, and refuses edits until the save ends", async () => {
    providePageSlots(pageSlots().service);
    const config = state<ConfigFormProps["config"]>({ values: { count: 1, mode: "a" }, secretsSet: [] });
    const saves: Readonly<Record<string, unknown>>[] = [];
    let finish = () => {};
    const Host = view("Host", (h) =>
      ConfigForm(h, {
        fields,
        config: get(config),
        onSave: (values) => {
          saves.push(values);
          return new Promise<void>((resolve) => {
            finish = () => {
              set(config, (now) => ({ values: { ...now!.values, ...values }, secretsSet: [] }));
              resolve();
            };
          });
        },
      }),
    );
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(element.querySelector("#config-count")).not.toBeNull());
    const input = element.querySelector<HTMLInputElement>("#config-count")!;
    const select = element.querySelector<HTMLSelectElement>("#config-mode")!;
    const toggle = element.querySelector<HTMLButtonElement>("button.switch")!;
    input.focus();
    input.value = "2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("blur"));
    await vi.waitFor(() => expect(input.readOnly).toBe(true));
    // Disabling the focused field would drop the focus to the page: it is marked so instead.
    for (const control of [input, select, toggle]) expect(control.disabled).toBe(false);
    expect(input.getAttribute("aria-disabled")).toBe("true");
    expect(select.getAttribute("aria-disabled")).toBe("true");
    // What is picked meanwhile is refused.
    toggle.click();
    select.value = "b";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(saves).toEqual([{ count: 2 }]);
    finish();
    await vi.waitFor(() => expect(input.readOnly).toBe(false));
    expect(input.hasAttribute("aria-disabled")).toBe(false);
    toggle.click();
    expect(saves).toEqual([{ count: 2 }, { on: true }]);
  });
});

describe("svg drop", () => {
  test("a drag stays over it while it moves onto its children, and ends as it leaves or drops", async () => {
    providePageSlots(pageSlots().service);
    const label = state("Drop a picture");
    const Host = view("Host", (h) =>
      KitSvgDrop(h, { props: { label: get(label), onSvg: () => {}, onProblem: () => {}, children: h.span.class("inner").children("icon") } }),
    );
    const { element } = mount(Host, {});
    await vi.waitFor(() => expect(element.querySelector("button .inner")).not.toBeNull());
    const button = element.querySelector("button")!;
    const inner = button.querySelector(".inner")!;
    const drag = (target: Element, type: string) => target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
    /** Draws once more (a new label), so what the button shows is what its state is now. */
    const drawn = async (next: string) => {
      set(label, next);
      await vi.waitFor(() => expect(button.getAttribute("aria-label")).toBe(next));
    };
    drag(button, "dragenter");
    drag(button, "dragover");
    await vi.waitFor(() => expect(button.hasAttribute("data-over")).toBe(true));
    // Onto its own child: the child's enter comes first, then the button's leave.
    drag(inner, "dragenter");
    drag(button, "dragleave");
    await drawn("Over the child");
    expect(button.hasAttribute("data-over")).toBe(true);
    // Back off the child, onto the button: again the enter first.
    drag(button, "dragenter");
    drag(inner, "dragleave");
    await drawn("Over the button");
    expect(button.hasAttribute("data-over")).toBe(true);
    drag(button, "dragleave");
    await vi.waitFor(() => expect(button.hasAttribute("data-over")).toBe(false));
    drag(button, "dragenter");
    drag(inner, "dragenter");
    await vi.waitFor(() => expect(button.hasAttribute("data-over")).toBe(true));
    drag(inner, "drop");
    await vi.waitFor(() => expect(button.hasAttribute("data-over")).toBe(false));
  });
});

describe("a drop's state", () => {
  test("counts the enters a drag has not left, and ends as it drops", () => {
    const over = dropMoved(dropMoved(DropIdle, { _tag: "Entered" }), { _tag: "Entered" });
    expect(over).toEqual({ _tag: "Over", depth: 2 });
    expect(dropMoved(over, { _tag: "Left" })).toEqual({ _tag: "Over", depth: 1 });
    expect(dropMoved(dropMoved(over, { _tag: "Left" }), { _tag: "Left" })).toEqual(DropIdle);
    expect(dropMoved(DropIdle, { _tag: "Left" })).toEqual(DropIdle);
    expect(dropMoved(over, { _tag: "Dropped" })).toEqual(DropIdle);
  });
});

describe("copy button", () => {
  test("arms no timer once it is gone, and ends its own as it goes", async () => {
    providePageSlots(pageSlots().service);
    let release!: () => void;
    const writing = new Promise<void>((resolve) => (release = resolve));
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => writing } });
    // The moment the button shows whether it copied: a timer that never fires, waiting until it is cleared.
    const waiting = new Set<number>();
    let timers = 0;
    const setTimer = globalThis.setTimeout;
    const clearTimer = globalThis.clearTimeout;
    const armed = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay?: number) => {
      if (delay !== 1500) return setTimer(run, delay);
      waiting.add(--timers);
      return timers;
    }) as unknown as typeof setTimeout);
    const cleared = vi.spyOn(globalThis, "clearTimeout").mockImplementation(((id: number) => {
      if (!waiting.delete(id)) clearTimer(id);
    }) as unknown as typeof clearTimeout);
    const gone = mount(KitCopyButton, { text: "a", label: "Copy a" });
    const stays = mount(KitCopyButton, { text: "b", label: "Copy b" });
    await vi.waitFor(() => expect(stays.element.querySelector("button svg")).not.toBeNull());
    gone.element.querySelector("button")!.click();
    stays.element.querySelector("button")!.click();
    gone.made.dispose();
    release();
    // Both copies are answered in the order they were asked: once the second shows, the first was answered.
    await vi.waitFor(() => expect(stays.element.querySelector("button")?.getAttribute("data-tip")).toBe("Copied"));
    const after = [...waiting];
    stays.made.dispose();
    const left = [...waiting];
    armed.mockRestore();
    cleared.mockRestore();
    if (clipboard === undefined) delete (navigator as { clipboard?: unknown }).clipboard;
    else Object.defineProperty(navigator, "clipboard", clipboard);
    expect(after).toHaveLength(1);
    expect(left).toEqual([]);
  });
});

describe("a copy's state", () => {
  test("shows the latest copy's answer, and only its moment ends", () => {
    const first = copyMoved(CopyIdle, { _tag: "Clicked", seq: 1 });
    const second = copyMoved(first, { _tag: "Clicked", seq: 2 });
    expect(copyMoved(second, { _tag: "Answered", seq: 1, ok: true })).toBe(second);
    const shown = copyMoved(second, { _tag: "Answered", seq: 2, ok: false });
    expect(shown).toEqual({ _tag: "Shown", seq: 2, ok: false });
    expect(copyMoved(shown, { _tag: "Faded", seq: 1 })).toBe(shown);
    expect(copyMoved(shown, { _tag: "Faded", seq: 2 })).toEqual(CopyIdle);
    expect(copyMoved(copyMoved(shown, { _tag: "Clicked", seq: 3 }), { _tag: "Faded", seq: 2 })).toEqual({ _tag: "Copying", seq: 3 });
  });
});
