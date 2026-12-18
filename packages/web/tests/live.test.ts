// @vitest-environment happy-dom
import { UiSchema } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Effect, Fiber, Layer, Schema } from "effect";
import { afterEach, describe, expect, test, vi } from "vitest";
import { fieldText, lazyViews, live, local, onUnmount, owned, Portal, ref, textValue, view } from "../src/live.ts";
import { effect, get, registry, root, set, signal, state } from "../src/reactive.ts";

/** Waits until `check` passes: a change is drawn once it has been taken in, not at once. */
const until = (check: () => void) => vi.waitFor(check);
/** The next animation frame, in which a field writes its controlled value back. */
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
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

  test("a field whose value an atom holds keeps fast typing: no keystroke is written over", async () => {
    const text = state("");
    const Field = view("Field", (h) => h.input.prop("value", get(text)).on("input", ({ value }) => (set(text, value), undefined)));
    const element = mount(Field);
    await until(() => expect(element.querySelector("input")).not.toBeNull());
    const input = element.querySelector("input")!;
    // The field writes its controlled value back in an animation frame: one falls after each keystroke, as when typing.
    for (const character of "quick brown fox") {
      input.value += character;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await nextFrame();
    }
    await nextFrame();
    expect(input.value).toBe("quick brown fox");
    expect(get(text)).toBe("quick brown fox");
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
        const [count, setCount] = signal(0);
        return { count, setCount };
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
  test("a field set with textValue keeps fast typing, and takes a text set from elsewhere", async () => {
    const text = state("");
    let late = true;
    const Field = view("Field", (h) =>
      h.input.prop(textValue, fieldText(get(text))).on("input", ({ value }) => {
        // The atom follows a keystroke late, as a busy page's does; or at once.
        if (late) setTimeout(() => set(text, value), 30);
        else set(text, value);
        return undefined;
      }),
    );
    const element = mount(Field);
    await until(() => expect(element.querySelector("input")).not.toBeNull());
    const input = element.querySelector("input")!;
    for (const typedNow of ["a", "ab", "abc"]) {
      input.value = typedNow;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await until(() => expect(get(text)).toBe("abc"));
    expect(input.value).toBe("abc");
    set(text, "");
    await until(() => expect(input.value).toBe(""));
    // Typed and cleared before the view drew what was typed: the clear still lands.
    late = false;
    input.value = "xyz";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    set(text, "");
    await until(() => expect(input.value).toBe(""));
  });
});

describe("text fields, restored", () => {
  test("a restore that matches an older keystroke still lands", async () => {
    const text = state("abc");
    const Field = view("Restored", (h) => h.input.prop(textValue, fieldText(get(text))).on("input", ({ value }) => (set(text, value), undefined)));
    const element = mount(Field);
    await until(() => expect(element.querySelector("input")?.value).toBe("abc"));
    const input = element.querySelector("input")!;
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    // Deleted, typed again, typed on, then put back by the page before any of it was drawn.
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
