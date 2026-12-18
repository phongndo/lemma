// @vitest-environment happy-dom
import { Actions, KEYMAP_PLUGIN } from "@lemma/actions";
import { SectionIds, SettingsSections } from "@lemma/settings";
import { extendWebPlugin, get, island, root, set, state } from "@lemma/web";
import type { Slot, WebPluginsService } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/index.ts";

type PluginStatus = ReturnType<WebPluginsService["list"]>[number];
type ReloadResult = Awaited<ReturnType<WebPluginsService["setConfig"]>>;

const ends: (() => void)[] = [];
const mount = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  ends.push(island(component, {}, element).dispose);
  return element;
};
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
  document.body.innerHTML = "";
});

/** A promise and what settles it, for a test to answer a call when it chooses. */
const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

const keymap = (bindings?: readonly string[]): PluginStatus => ({
  id: KEYMAP_PLUGIN,
  source: "bundled",
  enabled: true,
  provides: [],
  requires: [],
  state: "active",
  config: { values: bindings === undefined ? {} : { bindings }, secretsSet: [] },
});

/** Runs the plugin's setup over fakes with two actions, Alpha on mod+k and Beta on mod+j; `writes` are its config writes. */
const start = () => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any[]>();
  const list = state<readonly PluginStatus[]>([keymap()]);
  const writes: {
    readonly values: Readonly<Record<string, unknown>>;
    readonly done: (value: ReloadResult) => void;
    readonly fail: (error: unknown) => void;
  }[] = [];
  const actions = [
    { id: "test.alpha", title: "Alpha", keys: "mod+k", run: () => {} },
    { id: "test.beta", title: "Beta", keys: "mod+j", run: () => {} },
  ];
  /** What it reported: each failure's message and what it says failed. */
  const reports: [string, string | undefined][] = [];
  const services = {
    slots: {
      add: (slot: Slot<any>, item: any) => (added.set(slot.name, [...(added.get(slot.name) ?? []), item]), () => {}),
      list: (slot: Slot<any>) => (slot.name === Actions.name ? actions : (added.get(slot.name) ?? [])),
      get: () => undefined,
    },
    settings: { open: () => {} },
    webPlugins: {
      list: () => get(list),
      setConfig: (_target: PluginStatus, values: Readonly<Record<string, unknown>>) => {
        const call = deferred<ReloadResult>();
        writes.push({ values, done: call.resolve, fail: call.reject });
        return call.promise;
      },
    },
    notify: { toast: () => 0, report: (error: unknown, context?: string) => void reports.push([(error as Error).message, context]) },
  };
  const context = {
    id: "actions.keys-page",
    onCleanup: () => {},
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void fn(...args),
  };
  root((dispose) => {
    ends.push(dispose);
    definition.setup(services, context);
  });
  const section = added.get(SettingsSections.name)!.find((item) => item.id === SectionIds.keyboard);
  return { section, writes, list, reports };
};

const remove = (element: HTMLElement, title: string) => element.querySelector<HTMLButtonElement>(`[aria-label^="Remove "][aria-label$=" from ${title}"]`)!;
/** Whether the action shows no key: the list leaves out an action without one. */
const unbound = (element: HTMLElement, title: string) => remove(element, title) === null;

describe("Settings › Keyboard", () => {
  it("writes the changes one at a time, each over what is saved, so one that fails is neither shown nor written again", async () => {
    const { section, writes, list, reports } = start();
    const element = mount(section.body);
    await vi.waitFor(() => expect(remove(element, "Beta")).not.toBeNull());
    remove(element, "Alpha").click();
    await vi.waitFor(() => expect(unbound(element, "Alpha")).toBe(true));
    remove(element, "Beta").click();
    await vi.waitFor(() => expect(unbound(element, "Beta")).toBe(true));
    // The second waits for the first: two writes of the whole list at once could land in either order.
    expect(writes).toHaveLength(1);
    expect(writes[0]!.values).toEqual({ bindings: ["test.alpha ="] });
    writes[0]!.fail(new Error("refused"));
    // The first failing shows Alpha's key again, says why, and leaves the second shown.
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    await vi.waitFor(() => expect(unbound(element, "Alpha")).toBe(false));
    expect(unbound(element, "Beta")).toBe(true);
    expect(reports).toEqual([["refused", "Could not save the shortcut"]]);
    // The second is written over what is saved: without the first.
    const bindings = ["test.beta ="];
    expect(writes[1]!.values).toEqual({ bindings });
    set(list, [keymap(bindings)]);
    writes[1]!.done({} as ReloadResult);
    await vi.waitFor(() => expect(unbound(element, "Beta")).toBe(true));
    expect(unbound(element, "Alpha")).toBe(false);
  });
});
