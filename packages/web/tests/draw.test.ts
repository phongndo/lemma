// @vitest-environment happy-dom
import { UiSchema } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Effect, Fiber, Layer, Schema } from "effect";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Each, partView, providePageSlots } from "../src/parts.ts";
import { live, local, owned, view } from "../src/live.ts";
import type { Content } from "../src/live.ts";
import { get, pageState, set, state } from "../src/reactive.ts";
import { defineSlot, definePart } from "../src/slots.ts";
import type { Region, Slot, SlotItem, SlotsService } from "../src/slots.ts";

/** Waits until `check` passes: a change is drawn once it has been taken in, not at once. */
const until = (check: () => void) => vi.waitFor(check);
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
  providePageSlots(undefined);
});

/** Slots over plain atoms: what drawing reads of the page's. */
const fakeSlots = () => {
  const items = new Map<string, ReturnType<typeof state<readonly SlotItem<any>[]>>>();
  const failed: { readonly slot: string; readonly id: string; readonly error: unknown }[] = [];
  const atomOf = (slot: Slot<any>) => {
    let found = items.get(slot.name);
    // The page's, as the real slots' are: made by whichever view reads the slot first.
    if (found === undefined) items.set(slot.name, (found = pageState<readonly SlotItem<any>[]>([])));
    return found;
  };
  const visible = (slot: Slot<any>) => get(atomOf(slot)).filter((item) => !failed.some((f) => f.slot === slot.name && f.id === item.id));
  const service = {
    list: visible,
    first: (slot: Slot<any>) => visible(slot)[0],
    fail: (slot: Slot<any>, item: SlotItem<any>, error: unknown) => {
      failed.push({ slot: slot.name, id: item.id, error });
      set(atomOf(slot), (all) => [...all]);
    },
  } as unknown as SlotsService;
  return { service, failed, put: <T>(slot: Slot<T>, next: readonly SlotItem<T>[]) => set(atomOf(slot), next) };
};

const Row = (label: string, fail = false) =>
  view(`Row`, (h) => {
    if (fail) throw new Error(`${label} broke`);
    return h.li(label);
  });

describe("drawing slots", () => {
  test("Each follows its slot, and an item that throws fails as its own, leaving the rest", async () => {
    const slots = fakeSlots();
    providePageSlots(slots.service);
    const Rows = defineSlot<Region>("test.rows");
    const List = view("List", (h) => h.ul(Each(h, { slot: Rows })));
    const element = mount(List);
    slots.put(Rows, [
      { id: "a", component: Row("a") },
      { id: "b", component: Row("b") },
    ]);
    await until(() => expect(element.textContent).toBe("ab"));
    slots.put(Rows, [
      { id: "z", component: Row("z") },
      { id: "a", component: Row("a") },
      { id: "bad", component: Row("bad", true) },
    ]);
    await until(() => expect(slots.failed.map((failure) => failure.id)).toEqual(["bad"]));
    await until(() => expect(element.textContent).toBe("za"));
  });

  test("First shows the next item when the first throws, and a part's fallback when none is left", async () => {
    const slots = fakeSlots();
    providePageSlots(slots.service);
    const Fallback = view("Fallback", (h) => h.span("plain"));
    const Badge = definePart<{ readonly text: string }>("test.badge", Fallback);
    const Draw = partView(Badge);
    const Page = view("Page", (h) => h.div(Draw(h, { text: "hi" })));
    const element = mount(Page);
    await until(() => expect(element.textContent).toBe("plain"));
    const Fancy = view<{ readonly text: string }>("Fancy", (h, props) => h.b(props.text));
    slots.put(Badge, [
      { id: "broken", component: Row("x", true) },
      { id: "fancy", component: Fancy },
    ]);
    await until(() => expect(element.textContent).toBe("hi"));
  });

  test("a replaced part keeps the caller's content, its handlers, and the caller's state", async () => {
    const slots = fakeSlots();
    providePageSlots(slots.service);
    const Frame = definePart<{ readonly title: string; readonly children?: Content }>("test.frame");
    const DrawFrame = partView(Frame);
    const Plain = view<{ readonly title: string; readonly children?: Content }>("Plain", (h, props) =>
      h.section.class("plain").children(h.h2(props.title), props.children),
    );
    const Boxed = view<{ readonly title: string; readonly children?: Content }>("Boxed", (h, props) =>
      h.section.class("boxed").children(h.h3(props.title), props.children),
    );
    slots.put(Frame, [{ id: "plain", component: Plain }]);
    // Content handed to another component's view sends nothing: its handlers are the caller's functions.
    const Caller = view("Caller", (h, _props, model) => {
      const n = local(model, "n", 0);
      return h.div(DrawFrame(h, { title: "T", children: h.button.on("click", () => (set(n, (count) => count + 1), undefined)).children(`n=${get(n)}`) }));
    });
    const element = mount(Caller);
    await until(() => expect(element.querySelector("button")).not.toBeNull());
    element.querySelector("button")!.click();
    await until(() => expect(element.querySelector(".plain button")?.textContent).toBe("n=1"));
    slots.put(Frame, [{ id: "boxed", component: Boxed }]);
    await until(() => expect(element.querySelector(".boxed button")).not.toBeNull());
    element.querySelector("button")!.click();
    await until(() => expect(element.querySelector(".boxed button")?.textContent).toBe("n=2"));
    expect(element.querySelector(".boxed h3")?.textContent).toBe("T");
  });

  test("Each with a key of the caller's keeps each item's own instance as items are added before it", async () => {
    const slots = fakeSlots();
    providePageSlots(slots.service);
    const Rows = defineSlot<Region>("test.keyed");
    const mounts: string[] = [];
    const Mounted = (label: string) =>
      view(`Mounted`, (h, _props, model) => {
        owned(model, "mounted", () => mounts.push(label));
        return h.li(label);
      });
    // The same items each time: an item added again as a new object mounts fresh.
    const [a, b, z] = ["a", "b", "z"].map((id) => ({ id, component: Mounted(id) }));
    const List = view("List", (h) => h.ul(Each(h, { slot: Rows, key: "rows" })));
    const element = mount(List);
    slots.put(Rows, [a!, b!]);
    await until(() => expect(element.textContent).toBe("ab"));
    slots.put(Rows, [z!, a!, b!]);
    await until(() => expect(element.textContent).toBe("zab"));
    expect(mounts).toEqual(["a", "b", "z"]);
  });

  test("an item added again (a restart) mounts fresh", async () => {
    const slots = fakeSlots();
    providePageSlots(slots.service);
    const Counters = defineSlot<Region>("test.counters");
    const counter = () => {
      const Message = UiSchema.TaggedEnum({ ...live.message, Clicked: {} });
      return Html.component({ name: "Counter", model: Schema.Struct({ ...live.fields, n: Schema.Number }), message: Message }).make({
        init: () => ({ ...live.init(), n: 0 }),
        update: { ChangedLive: ($) => ({ ...$.model }), Clicked: ($) => $.evolve({ n: (n) => n + 1 }) },
        subscriptions: live.subscriptions,
        view: live.track((h, model) => h.button.on("click", Message.Clicked()).children(String(model.n))),
      });
    };
    const List = view("List", (h) => h.div(Each(h, { slot: Counters })));
    const element = mount(List);
    const first = counter();
    slots.put(Counters, [{ id: "c", component: first }]);
    await until(() => expect(element.querySelector("button")).not.toBeNull());
    element.querySelector("button")!.click();
    await until(() => expect(element.textContent).toBe("1"));
    slots.put(Counters, [{ id: "c", component: first }]);
    await until(() => expect(element.textContent).toBe("0"));
  });
});

describe("drawing one item twice", () => {
  test("a part drawn twice in one view gives each its own instance", async () => {
    const slots = fakeSlots();
    providePageSlots(slots.service);
    const Glyph = definePart<{ readonly name: string }>("test.glyph");
    slots.put(Glyph, [{ id: "glyph", component: view<{ readonly name: string }>("Glyph", (h, props) => h.i(props.name)) }]);
    const DrawGlyph = partView(Glyph);
    const Bar = view("Bar", (h) => h.div(DrawGlyph(h, { name: "a" }), DrawGlyph(h, { name: "b" })));
    const element = mount(Bar);
    await until(() => expect(element.textContent).toBe("ab"));
  });

  test("a part drawn inside a part, eight deep, keeps a short id: its key does not hold its drawer's path", async () => {
    const slots = fakeSlots();
    providePageSlots(slots.service);
    const Nest = definePart<{ readonly depth: number }>("test.nest");
    const DrawNest = partView(Nest);
    const ids: string[] = [];
    slots.put(Nest, [
      {
        id: "nest",
        component: view<{ readonly depth: number }>("Nest", (h, props) => {
          ids.push(h.id("probe"));
          return props.depth === 0 ? h.b("end") : h.div(DrawNest(h, { depth: props.depth - 1 }));
        }),
      },
    ]);
    const Top = view("Top", (h) => DrawNest(h, { depth: 8 }));
    const element = mount(Top);
    await until(() => expect(element.textContent).toBe("end"));
    // Each level adds its component and a fixed-length key, not the levels above escaped again.
    expect(Math.max(...ids.map((id) => id.length))).toBeLessThan(1_000);
  });
});

describe("what is no component", () => {
  test("an item whose component is a plain function fails as its plugin's, and the rest draw", async () => {
    const slots = fakeSlots();
    providePageSlots(slots.service);
    const Rows = defineSlot<Region>("test.plain");
    const List = view("List", (h) => h.ul(Each(h, { slot: Rows })));
    const element = mount(List);
    slots.put(Rows, [
      { id: "plain", component: (() => document.createElement("li")) as never },
      { id: "a", component: Row("a") },
    ]);
    await until(() => expect(slots.failed.map((failure) => failure.id)).toEqual(["plain"]));
    await until(() => expect(element.textContent).toBe("a"));
  });
});
