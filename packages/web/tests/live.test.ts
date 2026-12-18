// @vitest-environment happy-dom
import { UiSchema } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Effect, Fiber, Layer, Schema } from "effect";
import { afterEach, describe, expect, test, vi } from "vitest";
import { island, latest, lazyViews, live, local, onUnmount, owned, Portal, ref, view } from "../src/live.ts";
import type { Island } from "../src/live.ts";
import { batch, computed, currentOwner, effect, get, onCleanup, ownState, pageState, peek, registry, root, set, state, watch } from "../src/reactive.ts";
import { createNow } from "../src/now.ts";
import { Isolated } from "../src/draw.ts";

/** Waits until `check` passes: a change is drawn once it has been taken in, not at once. */
const until = (check: () => void) => vi.waitFor(check);
const running: Fiber.Fiber<unknown, unknown>[] = [];
const mount = (component: unknown, props: unknown = {}) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(Layer.launch(BrowserHost.mount(component as never, props as never, element) as Layer.Layer<never>).pipe(Effect.runFork));
  return element;
};
afterEach(async () => {
  for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
  document.body.innerHTML = "";
});

describe("live views", () => {
  test("draw again when an atom they read changes, and only for what they read", async () => {
    const name = state("Ada");
    const other = state(0);
    let draws = 0;
    const Greeting = view("Greeting", (h) => {
      draws++;
      return h.p(`hello ${get(name)}`);
    });
    const element = mount(Greeting);
    await until(() => expect(element.textContent).toBe("hello Ada"));
    set(name, "Grace");
    await until(() => expect(element.textContent).toBe("hello Grace"));
    const before = draws;
    // What it does not read draws nothing: the next draw is the one for its own change.
    set(other, 1);
    set(name, "Hopper");
    await until(() => expect(element.textContent).toBe("hello Hopper"));
    expect(draws).toBe(before + 1);
  });

  test("draw again for a state the draw changed after reading it", async () => {
    const source = state(5);
    const Copy = view("Copy", (h, _props, model) => {
      const copy = local(model, "copy", 0);
      const shown = get(copy);
      owned(model, "sync", () => effect(() => set(copy, get(source))));
      return h.p(String(shown));
    });
    const element = mount(Copy);
    await until(() => expect(element.textContent).toBe("5"));
    set(source, 6);
    await until(() => expect(element.textContent).toBe("6"));
  });

  test("draw a change before the next task: an event's change is on the page before the next event", async () => {
    const text = state("a");
    const Line = view("Line", (h) => h.p(get(text)));
    const element = mount(Line);
    await until(() => expect(element.textContent).toBe("a"));
    for (const next of ["b", "c", "d"]) {
      set(text, next);
      // Microtasks only: Effect UI flushes its draws in one.
      for (let turn = 0; turn < 5; turn++) await Promise.resolve();
      expect(element.textContent).toBe(next);
    }
  });

  test("send one message for the changes before a draw, however many there are", async () => {
    const a = state(0);
    const b = state(0);
    let messages = 0;
    const Message = UiSchema.TaggedEnum({ ...live.message });
    const Pair = Html.component({ name: "Pair", model: Schema.Struct({ ...live.fields }), message: Message }).make({
      init: live.init,
      update: { ChangedLive: ($) => (messages++, { ...$.model }) },
      subscriptions: live.subscriptions,
      view: live.track((h) => h.p(`${get(a)},${get(b)}`)),
    });
    const element = mount(Pair);
    await until(() => expect(element.textContent).toBe("0,0"));
    for (let n = 1; n <= 5; n++) set(a, n);
    set(b, 1);
    await until(() => expect(element.textContent).toBe("5,1"));
    expect(messages).toBe(1);
    set(b, 2);
    await until(() => expect(element.textContent).toBe("5,2"));
    expect(messages).toBe(2);
  });

  test("draw a view above one that hears a change at once if it waits to draw, though that one's message is on its way", async () => {
    const [a, b] = [state(0), state(0)];
    let outerDraws = 0;
    const Inner = view("WaitingInner", (h) => h.i(String(get(b))));
    const Outer = view("WaitingOuter", (h) => {
      outerDraws++;
      return h.div(String(get(a)), Inner(h, {}));
    });
    const element = mount(Outer);
    await until(() => expect(element.textContent).toBe("00"));
    const before = outerDraws;
    set(b, 1);
    set(a, 1);
    set(b, 2);
    expect(outerDraws).toBe(before + 1);
    await until(() => expect(element.textContent).toBe("12"));
  });

  test("draw what a batch sets once all of it is set, a view above another included", async () => {
    const [a, b, c] = [state(0), state(0), state(0)];
    const seen: string[] = [];
    const Inner = view("BatchInner", (h) => h.i(String(get(b))));
    const Outer = view("BatchOuter", (h) => {
      seen.push(`${get(a)}${peek(c)}`);
      return h.div(Inner(h, {}));
    });
    const element = mount(Outer);
    await until(() => expect(element.textContent).toBe("0"));
    seen.length = 0;
    batch(() => {
      set(a, 1);
      set(b, 1);
      set(c, 1);
    });
    await until(() => expect(element.textContent).toBe("1"));
    expect(seen).toEqual(["11"]);
  });

  test("take props of any shape, and a caller's content in a slot", async () => {
    const clicks: string[] = [];
    const Card = view<{ readonly title: string; readonly onPick: (id: string) => void }, "children">(
      "Card",
      (h, props) =>
        h.section(
          h.h2(props.title),
          h.button.on("click", () => {
            props.onPick("x");
            return undefined;
          }),
          h.slots.children,
        ),
      { slots: ["children"] },
    );
    const count = state(0);
    const Page = view("Page", (h) => Card(h, { props: { title: `n=${get(count)}`, onPick: (id) => clicks.push(id) }, slots: { children: h.em("inside") } }));
    const element = mount(Page);
    await until(() => expect(element.querySelector("button")).not.toBeNull());
    element.querySelector("button")!.click();
    set(count, 1);
    await until(() => expect(element.querySelector("h2")?.textContent).toBe("n=1"));
    expect(clicks).toEqual(["x"]);
    expect(element.querySelector("h2")?.textContent).toBe("n=1");
    expect(element.querySelector("section em")?.textContent).toBe("inside");
  });

  test("a component of its own Model follows atoms too, and keeps instance state apart", async () => {
    const label = state("row");
    const Message = UiSchema.TaggedEnum({ ...live.message, ClickedToggle: {} });
    const Row = Html.component({ name: "Row", model: Schema.Struct({ ...live.fields, open: Schema.Boolean }), message: Message }).make({
      init: () => ({ ...live.init(), open: false }),
      update: { ChangedLive: ($) => ({ ...$.model }), ClickedToggle: ($) => $.evolve({ open: (open) => !open }) },
      subscriptions: live.subscriptions,
      view: live.track((h, model) => {
        const hovered = local(model, "hovered", false);
        return h.button
          .on("click", Message.ClickedToggle())
          .on("mouseenter", () => {
            set(hovered, true);
            return undefined;
          })
          .children(`${get(label)}:${model.open ? "open" : "shut"}:${get(hovered) ? "hover" : "-"}`);
      }),
    });
    const List = view("List", (h) => h.div(Row(h, { key: "a" }), Row(h, { key: "b" })));
    const element = mount(List);
    await until(() => expect(element.querySelectorAll("button")).toHaveLength(2));
    const [a, b] = [...element.querySelectorAll("button")];
    a!.click();
    b!.dispatchEvent(new Event("mouseenter"));
    set(label, "item");
    await until(() => expect([...element.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["item:open:-", "item:shut:hover"]));
  });

  test("an instance's own state goes from the registry when it unmounts", async () => {
    const shown = state(true);
    const Item = view<{ readonly n: number }>("Item", (h, props, model) => h.li(String(get(local(model, "n", props.n)))));
    const List = view("List", (h) => h.ul(...(get(shown) ? Array.from({ length: 200 }, (_, n) => Item(h, { key: String(n), props: { n } })) : [])));
    const element = mount(List);
    await until(() => expect(element.querySelectorAll("li")).toHaveLength(200));
    const drawn = registry.getNodes().size;
    set(shown, false);
    await until(() => expect(element.querySelectorAll("li")).toHaveLength(0));
    await until(() => expect(registry.getNodes().size).toBeLessThanOrEqual(drawn - 200));
  });

  test("ref hands over the element once, and its cleanup runs when the element goes", async () => {
    const shown = state(true);
    const events: string[] = [];
    const Host = view("Host", (h) =>
      get(shown)
        ? h.div.onMount(
            ref<HTMLDivElement>((node) => {
              events.push(`attach ${node.tagName}`);
              return () => events.push("detach");
            }),
          )
        : h.p("gone"),
    );
    mount(Host);
    await until(() => expect(events).toEqual(["attach DIV"]));
    set(shown, false);
    await until(() => expect(events).toEqual(["attach DIV", "detach"]));
  });
});

describe("portals", () => {
  test("draw at the body's end, follow their caller and what they read, and go with it", async () => {
    const shown = state(true);
    const label = state("menu");
    const clicks: string[] = [];
    const Host = view("Host", (h) =>
      h.div
        .class("clipped")
        .children(get(shown) ? Portal(h, (portal) => portal.button.on("click", () => (clicks.push(get(label)), undefined)).children(get(label))) : null),
    );
    const element = mount(Host);
    const portalled = () => document.querySelector<HTMLElement>("[data-portal] button");
    await until(() => expect(portalled()?.textContent).toBe("menu"));
    expect(element.querySelector("button")).toBeNull();
    set(label, "renamed");
    await until(() => expect(portalled()?.textContent).toBe("renamed"));
    portalled()!.click();
    set(shown, false);
    await until(() => expect(document.querySelector("[data-portal]")).toBeNull());
    expect(clicks).toEqual(["renamed"]);
  });
});

describe("several nodes", () => {
  test("a view that draws a list places each in its parent, with no box of its own, as the list grows, shrinks, and empties", async () => {
    const count = state(2);
    const Row = view("Row", (h) => Array.from({ length: get(count) }, (_, index) => h.b.key(String(index)).children(String(index))));
    const Host = view("Host", (h) => h.div.class("row").children(h.i("first"), Row(h, {}), h.i("last")));
    const element = mount(Host);
    const shape = () => [...element.querySelector(".row")!.childNodes].map((node) => (node.nodeType === 3 ? `"${node.textContent}"` : node.textContent));
    await until(() => expect(shape()).toEqual(["first", "0", "1", "last"]));
    set(count, 3);
    await until(() => expect(shape()).toEqual(["first", "0", "1", "2", "last"]));
    set(count, 0);
    // Nothing keeps its place with an empty text, so what comes back lands where the list was.
    await until(() => expect(shape()).toEqual(["first", '""', "last"]));
    set(count, 1);
    await until(() => expect(shape()).toEqual(["first", "0", "last"]));
  });
});

describe("an instance's own", () => {
  test("a view may draw nothing; what it made for itself, and its unmount, end when it goes", async () => {
    const shown = state(true);
    const events: string[] = [];
    const Clock = view("Clock", (h, _props, model) => {
      const ticks = owned(model, "ticks", () => {
        // The instance's own, as what its maker returns is.
        const count = ownState(0);
        return { count: () => get(count) };
      });
      onUnmount(model, "log", () => events.push("unmounted"));
      return h.i(String(ticks.count()));
    });
    const Nothing = view("Nothing", () => null);
    const Host = view("Host", (h) => h.div(get(shown) ? Clock(h, {}) : null, Nothing(h, {})));
    const element = mount(Host);
    await until(() => expect(element.querySelector("i")?.textContent).toBe("0"));
    set(shown, false);
    await until(() => expect(events).toEqual(["unmounted"]));
    expect(element.querySelector("i")).toBeNull();
  });

  test("its unmount still reads its own state and its latest draw's values", async () => {
    const shown = state(true);
    const said: string[] = [];
    const Draft = view<{ readonly label: string }>("Draft", (h, props, model) => {
      const text = local(model, "text", "");
      const label = latest(model, "label", props.label);
      // Asked for again by name, as a cleanup written apart from the render would.
      onUnmount(model, "save", () => said.push(`${label()}: ${get(local(model, "text", ""))}`));
      return h.input.on("input", ({ value }) => (set(text, value), undefined));
    });
    const element = mount(view("Host", (h) => h.div(get(shown) ? Draft(h, { props: { label: "note" } }) : null)));
    await until(() => expect(element.querySelector("input")).not.toBeNull());
    const input = element.querySelector("input")!;
    input.value = "kept";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    set(shown, false);
    await until(() => expect(said).toEqual(["note: kept"]));
  });

  test("a view whose first draw throws lets go of what it made for itself", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const tick = state(0);
      const seen: number[] = [];
      const events: string[] = [];
      const Broken = view("Broken", (_h, _props, model) => {
        owned(model, "watch", () => effect(() => void seen.push(get(tick))));
        onUnmount(model, "log", () => events.push("unmounted"));
        throw new Error("first draw failed");
      });
      const element = mount(view("Host", (h) => h.div(Isolated(h, { component: Broken }))));
      await until(() => expect(element.querySelector("div")).not.toBeNull());
      await until(() => expect(events).toEqual(["unmounted"]));
      set(tick, 1);
      expect(seen).toEqual([0]);
    } finally {
      errors.mockRestore();
    }
  });
});

describe("state made as a view draws", () => {
  test("is reported once per view, by name; an instance's own state and a cache's page state are not", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const tick = state(0);
      const Leaky = view("Leaky", (h) => h.p(String(get(state(get(tick))))));
      const cache = new Map<string, ReturnType<typeof pageState<number>>>();
      const cached = (key: string) => cache.get(key) ?? cache.set(key, pageState(2)).get(key)!;
      const Fine = view("Fine", (h, _props, model) => {
        const mine = owned(model, "mine", () => ownState(3));
        return h.p(`${get(local(model, "n", 1))} ${get(cached("two"))} ${get(mine)} ${get(tick)}`);
      });
      const element = mount(view("Both", (h) => h.div(Leaky(h, {}), Fine(h, {}))));
      await until(() => expect(element.textContent).toBe("01 2 3 0"));
      set(tick, 1);
      await until(() => expect(element.textContent).toBe("11 2 3 1"));
      const said = errors.mock.calls.map(([message]) => String(message));
      expect(said.filter((message) => message.includes('"Leaky" made a state'))).toHaveLength(1);
      expect(said.filter((message) => message.includes('"Fine"'))).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  test("an effect, a computed, a root, or a cleanup made under no owner is reported once per view; one an instance owns is not", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const tick = state(0);
      const makers = {
        DrawnEffect: () => void effect(() => void get(tick)),
        DrawnWatch: () => void watch(tick, () => {}),
        DrawnComputed: () => void computed(() => get(tick)),
        DrawnRoot: () => void root(() => {}),
        DrawnCleanup: () => onCleanup(() => {}),
      };
      const views = Object.entries(makers).map(([name, make]) =>
        view(name, (h) => {
          make();
          return h.i(String(get(tick)));
        }),
      );
      const Owned = view("OwnedEffect", (h, _props, model) => {
        owned(model, "watch", () => effect(() => void get(tick)));
        onUnmount(model, "log", () => {});
        return h.i(String(get(tick)));
      });
      const element = mount(view("All", (h) => h.div(...views.map((made) => made(h, {})), Owned(h, {}))));
      await until(() => expect(element.textContent).toBe("000000"));
      set(tick, 1);
      await until(() => expect(element.textContent).toBe("111111"));
      const said = errors.mock.calls.map(([message]) => String(message));
      for (const name of Object.keys(makers)) expect(said.filter((message) => message.includes(`"${name}" made`))).toHaveLength(1);
      expect(said.filter((message) => message.includes('"OwnedEffect"'))).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  test("a view drawn into an island as another draws is no fault of the one drawing", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const Inner = view("IslandInner", (h) => h.b("in"));
      const holder = document.createElement("div");
      let made: Island<{}> | undefined;
      const Outer = view("IslandOuter", (h) => {
        made ??= island(Inner, {}, holder);
        return h.p("out");
      });
      mount(Outer);
      await until(() => expect(holder.textContent).toBe("in"));
      made?.dispose();
      expect(errors.mock.calls.map(([message]) => String(message)).filter((message) => message.includes("as it drew"))).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  test("a view draws under no owner, even inside a set made in a root", async () => {
    const outer = state(0);
    const inner = state(0);
    const owners: unknown[] = [];
    const Inner = view("Inner", (h) => h.i(String(get(inner))));
    const Outer = view("Outer", (h) => {
      owners.push(currentOwner());
      return h.div(String(get(outer)), Inner(h, {}));
    });
    const element = mount(Outer);
    await until(() => expect(element.textContent).toBe("00"));
    root(() => {
      set(outer, 1);
      set(inner, 1);
    });
    await until(() => expect(element.textContent).toBe("11"));
    expect(owners.filter((owner) => owner !== undefined)).toEqual([]);
  });

  test("a clock an instance makes for itself goes from the registry with it", async () => {
    const shown = state(true);
    const Ticking = view("Ticking", (h, _props, model) => {
      const now = owned(model, "now", () => createNow(60_000));
      return h.i(String(now() > 0));
    });
    const Clocks = view("Clocks", (h) => h.div(...(get(shown) ? Array.from({ length: 100 }, (_, n) => Ticking(h, { key: String(n), props: {} })) : [])));
    const element = mount(Clocks);
    await until(() => expect(element.querySelectorAll("i")).toHaveLength(100));
    const drawn = registry.getNodes().size;
    set(shown, false);
    await until(() => expect(element.querySelectorAll("i")).toHaveLength(0));
    await until(() => expect(registry.getNodes().size).toBeLessThanOrEqual(drawn - 100));
  });
});

describe("faults", () => {
  test("what an instance makes for itself that throws is the fault of the plugin whose setup made the view", async () => {
    const faults: unknown[] = [];
    const broken = state(false);
    const Faulty = root(
      () =>
        view("Faulty", (h, _props, model) => {
          owned(model, "watch", () =>
            effect(() => {
              if (get(broken)) throw new Error("instance effect failed");
            }),
          );
          return h.i("drawn");
        }),
      (error) => faults.push(error),
    );
    const element = mount(Faulty);
    await until(() => expect(element.textContent).toBe("drawn"));
    set(broken, true);
    await until(() => expect(faults).toHaveLength(1));
  });
});

describe("text fields", () => {
  test("a field whose value an atom holds takes each keystroke, and a text set from elsewhere", async () => {
    const text = state("");
    const Field = view("Field", (h) => h.input.prop("value", get(text)).on("input", ({ value }) => (set(text, value), undefined)));
    const element = mount(Field);
    await until(() => expect(element.querySelector("input")).not.toBeNull());
    const input = element.querySelector("input")!;
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    for (const typedNow of ["a", "ab", "abc"]) type(typedNow);
    await until(() => expect(get(text)).toBe("abc"));
    expect(input.value).toBe("abc");
    set(text, "");
    await until(() => expect(input.value).toBe(""));
    // Typed and cleared in one turn, before any draw: the clear lands.
    type("xyz");
    set(text, "");
    await until(() => expect(input.value).toBe(""));
    // Deleted, typed again, typed on, then put back by the page before any of it was drawn: the page's text lands.
    set(text, "abc");
    await until(() => expect(input.value).toBe("abc"));
    type("ab");
    type("abc");
    type("abcd");
    set(text, "abc");
    await until(() => expect(input.value).toBe("abc"));
  });
});

describe("views loaded on demand", () => {
  test("draw nothing until their module loads, then its view; a failed load is the plugin's fault, and the next draw loads again", async () => {
    const faults: unknown[] = [];
    let loads = 0;
    let fail = true;
    const Late = view("Late", (h) => h.b.class("late").children("loaded"));
    const views = root(
      () =>
        lazyViews(async () => {
          loads++;
          if (fail) throw new Error("chunk failed");
          return { Late };
        }),
      (error) => faults.push(error),
    );
    const LateView = views("Late");
    // Each draw of a new key mounts a new instance: the first one's load failed, the second's loads again.
    const key = state("first");
    const Host = view("LazyHost", (h) => h.div.class("host").children("before ", LateView(h, { key: get(key) })));
    const element = mount(Host);
    await until(() => expect(faults.map(String)).toEqual(["Error: chunk failed"]));
    expect(element.querySelector(".late")).toBeNull();
    fail = false;
    set(key, "second");
    await until(() => expect(element.querySelector(".late")?.textContent).toBe("loaded"));
    expect(loads).toBe(2);
  });
});
