// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "@lemma/contracts";
import { createDialogs, Layers } from "@lemma/frame";
import type { DialogsService } from "@lemma/frame";
import { DialogPart, MenuItemPart, PopoverPart } from "@lemma/look";
import type { DialogProps, MenuItemProps, PopoverProps } from "@lemma/look";
import type { ProfileInfo } from "@lemma/profiles";
import { SettingsGroups, SettingsMenu } from "@lemma/settings";
import { extendWebPlugin, providePageSlots, root, view } from "@lemma/web";
import type { Slot, SlotItem, SlotsService } from "@lemma/web";

/** A promise and what settles it, for a call a test answers when it chooses. */
const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

/** The desktop app's bridge, read as the web half loads: each profile it is asked to open waits for the test. */
const opened: { readonly name: string; readonly done: ReturnType<typeof deferred<void>> }[] = [];
(window as unknown as { lemmaDesktop: unknown }).lemmaDesktop = {
  openProfile: (name: string) => {
    const done = deferred<void>();
    opened.push({ name, done });
    return done.promise;
  },
};
const { default: plugin } = await import("../src/web.ts");

const running: Fiber.Fiber<unknown, unknown>[] = [];
const mount = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(Layer.launch(BrowserHost.mount(component as never, {} as never, element) as Layer.Layer<never>).pipe(Effect.runFork));
  return element;
};

/** Parts drawn plainly: a popover shows its items at once, a menu item is a button, a dialog a section. */
const withParts = () => {
  const Popover = view<PopoverProps>("TestPopover", (h, props) => h.div.class("popover").children(props.children(h, () => {})));
  const MenuItem = view<MenuItemProps>("TestMenuItem", (h, props) =>
    h.button
      .attr("role", "menuitem")
      .on("click", () => (props.close(), props.run(), undefined))
      .children(props.label),
  );
  const Dialog = view<DialogProps>("TestDialog", (h, props) =>
    h.section.class("dialog", props.class).children(props.title ?? null, props.children, props.footer ?? null),
  );
  const parts = new Map<string, SlotItem<any>>([
    [PopoverPart.name, { id: "popover", component: Popover }],
    [MenuItemPart.name, { id: "menu-item", component: MenuItem }],
    [DialogPart.name, { id: "dialog", component: Dialog }],
  ]);
  const first = (slot: Slot<any>) => parts.get(slot.name);
  providePageSlots({ list: (slot: Slot<any>) => (first(slot) === undefined ? [] : [first(slot)!]), first, fail: () => undefined } as unknown as SlotsService);
};

beforeEach(() => {
  opened.length = 0;
  withParts();
});
/** Ends each plugin a test started. */
const stops: (() => void)[] = [];
afterEach(async () => {
  for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
  for (const stop of stops.splice(0)) stop();
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

const profile = (name: string, patch: Partial<ProfileInfo> = {}): ProfileInfo => ({
  name,
  default: name === "default",
  current: name === "default",
  running: false,
  avatar: { kind: "pattern", seed: name },
  ...patch,
});

/** Runs the web half's setup over fakes: each call to the host waits for the test to answer it. */
const start = () => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any>();
  const calls: { readonly id: string; readonly payload: unknown; readonly reply: ReturnType<typeof deferred<unknown>> }[] = [];
  // The frame's own dialogs, made under the plugin's owner below.
  let dialogs!: DialogsService;
  let connected: (() => void) | undefined;
  const report = vi.fn();
  const services = {
    slots: { add: (slot: Slot<any>, item: any) => (added.set(`${slot.name}:${item.id}`, item), () => {}) },
    client: {
      onConnect: (listener: () => void) => ((connected = listener), () => {}),
      channel: {
        call: (channel: { readonly id: string }, payload: unknown) => {
          const reply = deferred<unknown>();
          calls.push({ id: channel.id, payload, reply });
          return reply.promise;
        },
      },
    },
    router: { href: () => "#" },
    notify: { report, toast: () => 0, dismiss: () => {} },
    get dialogs() {
      return dialogs;
    },
  };
  const context = {
    id: "profiles.switcher",
    onCleanup: () => {},
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void (async () => fn(...args))().catch(report),
  };
  // As the runtime runs it: under an owner of its own, which ends as the plugin stops.
  root((dispose) => {
    stops.push(dispose);
    dialogs = createDialogs();
    definition.setup(services, context);
  });
  /** Answers the calls to `id` not answered yet, oldest first. */
  const answer = (id: string, value: unknown) => {
    for (const call of calls.filter((each) => each.id === id && !answered.has(each))) {
      answered.add(call);
      call.reply.resolve(value);
    }
  };
  const answered = new Set<(typeof calls)[number]>();
  const pending = (id: string) => calls.filter((each) => each.id === id && !answered.has(each));
  const listProfiles = (list: readonly ProfileInfo[]) => {
    connected?.();
    answer("profiles.list", list);
  };
  /** Every profile's row, in one view, as Settings › Profiles draws them. */
  const rows = () => {
    const group = added.get(`${SettingsGroups.name}:profiles.list`);
    return view("Rows", (h) => h.div((group.entries() as { view: any }[]).map((entry, index) => entry.view(h, { key: String(index), props: {} })) as never));
  };
  return { added, calls, answered, current: () => dialogs.current(), dialogs, report, connected: () => connected?.(), answer, pending, listProfiles, rows };
};

const button = (element: HTMLElement, text: string, within = "") =>
  [...element.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((candidate) => candidate.textContent === text);
const rowOf = (element: HTMLElement, title: string) =>
  [...element.querySelectorAll<HTMLElement>(".profiles-row")].find((row) => row.querySelector(".profiles-name")?.textContent === title)!;
/** Lets the work a settled call started run: its continuations, and the draw they cause, are microtasks. */
const microtasks = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("profiles.switcher's web half", () => {
  it("keeps a profile that is opening from opening again when another one finishes opening", async () => {
    const page = start();
    page.listProfiles([profile("default"), profile("alpha"), profile("beta")]);
    const element = mount(page.rows());
    await vi.waitFor(() => expect(element.querySelectorAll(".profiles-row").length).toBe(3));
    button(rowOf(element, "Alpha"), "Open")!.click();
    button(rowOf(element, "Beta"), "Open")!.click();
    await vi.waitFor(() => expect(opened.map((each) => each.name)).toEqual(["alpha", "beta"]));
    await vi.waitFor(() => expect(rowOf(element, "Beta").querySelector(".setting-desc")?.textContent).toBe("Starting…"));
    // Alpha's window opens; Beta's has not. Its end lists the profiles again.
    opened[0]!.done.resolve();
    await vi.waitFor(() => expect(page.pending("profiles.list").length).toBe(1));
    await microtasks();
    expect(rowOf(element, "Beta").querySelector(".setting-desc")?.textContent).toBe("Starting…");
    expect(button(rowOf(element, "Beta"), "Open")!.disabled).toBe(true);
    button(rowOf(element, "Beta"), "Open")!.click();
    expect(opened.map((each) => each.name)).toEqual(["alpha", "beta"]);
  });

  it("opens a profile once from the menu while its row opens it", async () => {
    const page = start();
    page.listProfiles([profile("default"), profile("alpha"), profile("beta")]);
    const element = mount(page.rows());
    await vi.waitFor(() => expect(element.querySelectorAll(".profiles-row").length).toBe(3));
    const menu = mount(view("Menu", (h) => page.added.get(`${SettingsMenu.name}:profiles`).component(h, { props: { close: () => {} } })));
    await vi.waitFor(() => expect(menu.querySelectorAll(".profiles-item").length).toBe(2));
    button(rowOf(element, "Alpha"), "Open")!.click();
    // Each opens as it is clicked, or not at all.
    [...menu.querySelectorAll<HTMLButtonElement>(".profiles-item")].find((item) => item.textContent?.includes("Alpha"))!.click();
    expect(opened.map((each) => each.name)).toEqual(["alpha"]);
  });

  it("keeps a profile that is stopping from stopping again when another one finishes stopping", async () => {
    const page = start();
    page.listProfiles([profile("default"), profile("alpha", { running: true }), profile("beta", { running: true })]);
    const element = mount(page.rows());
    await vi.waitFor(() => expect(element.querySelectorAll(".profiles-row").length).toBe(3));
    button(rowOf(element, "Alpha"), "Stop")!.click();
    button(rowOf(element, "Beta"), "Stop")!.click();
    await vi.waitFor(() => expect(page.pending("profiles.stop").length).toBe(2));
    await vi.waitFor(() => expect(rowOf(element, "Beta").querySelector(".setting-desc")?.textContent).toBe("Stopping…"));
    // Alpha's host stops; Beta's has not.
    const [alpha] = page.pending("profiles.stop");
    page.answered.add(alpha!);
    alpha!.reply.resolve(undefined);
    // Its end lists the profiles again.
    await vi.waitFor(() => expect(page.pending("profiles.list").length).toBe(1));
    await microtasks();
    expect(rowOf(element, "Beta").querySelector(".setting-desc")?.textContent).toBe("Stopping…");
    expect(button(rowOf(element, "Beta"), "Stop")).toBeUndefined();
  });

  it("shows the latest listing when an earlier one answers after it", async () => {
    const page = start();
    page.connected();
    page.connected();
    const [first, second] = page.pending("profiles.list");
    second!.reply.resolve([profile("default"), profile("alpha"), profile("beta")]);
    page.answered.add(second!);
    await vi.waitFor(() => expect(page.added.get(`${SettingsGroups.name}:profiles.list`).entries().length).toBe(3));
    first!.reply.resolve([profile("default")]);
    page.answered.add(first!);
    await microtasks();
    expect(page.added.get(`${SettingsGroups.name}:profiles.list`).entries().length).toBe(3);
  });

  it("closes the delete dialog when its profile goes", async () => {
    const page = start();
    page.listProfiles([profile("default"), profile("alpha")]);
    const element = mount(page.rows());
    const layer = mount(page.added.get(`${Layers.name}:profiles.delete`).component);
    await vi.waitFor(() => expect(element.querySelectorAll(".profiles-row").length).toBe(2));
    button(rowOf(element, "Alpha"), "Delete…")!.click();
    await vi.waitFor(() => expect(layer.querySelector(".profiles-dialog")).not.toBeNull());
    expect(page.current()).toBe("profiles.delete");
    // Deleted from another client: the next listing has no Alpha.
    page.listProfiles([profile("default")]);
    await vi.waitFor(() => expect(layer.querySelector(".profiles-dialog")).toBeNull());
    expect(page.current()).toBeUndefined();
  });

  it("keeps the profiles and the delete dialog when a listing fails, and reports it", async () => {
    const page = start();
    page.listProfiles([profile("default"), profile("alpha"), profile("beta")]);
    const element = mount(page.rows());
    await vi.waitFor(() => expect(element.querySelectorAll(".profiles-row").length).toBe(3));
    const layer = mount(page.added.get(`${Layers.name}:profiles.delete`).component);
    button(rowOf(element, "Alpha"), "Delete…")!.click();
    await vi.waitFor(() => expect(layer.querySelector(".profiles-dialog")).not.toBeNull());
    // A listing asked meanwhile (a reconnect) fails.
    page.connected();
    await vi.waitFor(() => expect(page.pending("profiles.list").length).toBe(1));
    const [failing] = page.pending("profiles.list");
    page.answered.add(failing!);
    failing!.reply.reject(new Error("timed out"));
    await vi.waitFor(() => expect(page.report).toHaveBeenCalledWith(expect.objectContaining({ message: "timed out" }), "Could not list the profiles"));
    await microtasks();
    expect(element.querySelectorAll(".profiles-row").length).toBe(3);
    expect(layer.querySelector(".profiles-dialog")).not.toBeNull();
    expect(page.current()).toBe("profiles.delete");
  });

  it("shows no profiles when the host does not serve the list", async () => {
    const page = start();
    page.listProfiles([profile("default"), profile("alpha")]);
    const element = mount(page.rows());
    await vi.waitFor(() => expect(element.querySelectorAll(".profiles-row").length).toBe(2));
    // The plugin turned off on the host: nothing answers for the channel.
    page.connected();
    const [unserved] = page.pending("profiles.list");
    page.answered.add(unserved!);
    unserved!.reply.reject(new HostError({ code: "NotFound", subject: "profiles.list", message: 'No channel "profiles.list"' }));
    await vi.waitFor(() => expect(element.querySelectorAll(".profiles-row").length).toBe(0));
    expect(page.report).not.toHaveBeenCalled();
  });
});
