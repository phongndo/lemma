// @vitest-environment happy-dom
import { Actions } from "@lemma/actions";
import { APPEARANCE_PLUGIN, LOOK_PLUGINS, SettingRowPart, Themes } from "@lemma/look";
import { SettingsGroups } from "@lemma/settings";
import { extendWebPlugin, get, island, providePageSlots, root, set, state, view } from "@lemma/web";
import type { Slot, SlotsService, WebPluginsService } from "@lemma/web";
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
  providePageSlots(undefined);
});

/** A setting row drawn plainly, its control in it: what the kit would draw around it. */
const Row = view<{ readonly children: unknown }>("Row", (h, props) => h.div.class("row").children(props.children as never));
const withRows = () => {
  const row = { id: "row", component: Row };
  providePageSlots({
    list: () => [],
    first: (slot: Slot<any>) => (slot.name === SettingRowPart.name ? row : undefined),
    fail: () => undefined,
  } as unknown as SlotsService);
};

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

/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

const status = (id: string, extra: Partial<PluginStatus> = {}): PluginStatus => ({
  id,
  source: "bundled",
  enabled: true,
  provides: [],
  requires: [],
  state: "active",
  ...extra,
});

/** Runs the plugin's setup over fakes; `calls` are its config writes and switches, each answered by the test. */
const start = () => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any[]>();
  const list = state<readonly PluginStatus[]>([
    status(APPEARANCE_PLUGIN, { config: { values: {}, secretsSet: [] } }),
    status(LOOK_PLUGINS.diagrams, { enabled: false, state: "disabled" }),
  ]);
  const calls: { readonly what: unknown; readonly done: (value: ReloadResult) => void; readonly fail: (error: unknown) => void }[] = [];
  const call = (what: unknown) => {
    const answer = deferred<ReloadResult>();
    calls.push({ what, done: answer.resolve, fail: answer.reject });
    return answer.promise;
  };
  const themes = [
    { id: "day", title: "Day", scheme: "light", colors: {} },
    { id: "night", title: "Night", scheme: "dark", colors: {} },
  ];
  const services = {
    slots: {
      add: (slot: Slot<any>, item: any) => (added.set(slot.name, [...(added.get(slot.name) ?? []), item]), () => {}),
      list: (slot: Slot<any>) => (slot.name === Themes.name ? themes : (added.get(slot.name) ?? [])),
      get: () => undefined,
    },
    webPlugins: {
      list: () => get(list),
      safe: true,
      setConfig: (_target: PluginStatus, values: unknown) => call({ values }),
      setEnabled: (target: PluginStatus, enabled: boolean) => call({ id: target.id, enabled }),
    },
    notify: { toast: () => 0, report: () => {} },
  };
  const context = {
    id: "look.appearance-page",
    onCleanup: () => {},
    listen: () => {},
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void fn(...args),
  };
  root((dispose) => {
    ends.push(dispose);
    definition.setup(services, context);
  });
  const theme = added.get(Actions.name)!.find((item) => item.id === "appearance.theme");
  /** Whether the palette's Theme page marks `scheme` as the one set. */
  const current = (scheme: string) =>
    theme
      .page()
      .items()
      .find((item: any) => item.key === `appearance.scheme:${scheme}`).current as boolean;
  const pick = (scheme: string) =>
    theme
      .page()
      .items()
      .find((item: any) => item.key === `appearance.scheme:${scheme}`)
      .run();
  const switches = added.get(SettingsGroups.name)!.find((group) => group.id === "appearance.plugins");
  return { calls, list, current, pick, switches };
};

describe("Settings › Appearance", () => {
  it("keeps a later change shown when an earlier one fails, and writes them one at a time", async () => {
    const { calls, current, pick } = start();
    expect(current("system")).toBe(true);
    pick("dark");
    expect(current("dark")).toBe(true);
    pick("light");
    expect(current("light")).toBe(true);
    // The second waits for the first.
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    calls[0]!.fail(new Error("refused"));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    // The first failing leaves the second shown while it is written.
    expect(current("light")).toBe(true);
    expect(calls[1]!.what).toEqual({ values: { scheme: "light" } });
  });

  it("shows the last turn of a look switch until it is done, without flicking back between", async () => {
    withRows();
    const { calls, list, switches } = start();
    const row = switches.entries().find((entry: any) => entry.id === LOOK_PLUGINS.diagrams);
    const element = mount(row.view);
    const box = await vi.waitFor(() => {
      const found = element.querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(found).not.toBeNull();
      return found!;
    });
    const flip = (on: boolean) => {
      box.checked = on;
      box.dispatchEvent(new Event("change", { bubbles: true }));
    };
    flip(true);
    await vi.waitFor(() => expect(box.checked).toBe(true));
    flip(false);
    await vi.waitFor(() => expect(box.checked).toBe(false));
    // The first turn lands: the list has it on, but the switch shows the turn still to come.
    set(list, (now) => now.map((each) => (each.id === LOOK_PLUGINS.diagrams ? { ...each, enabled: true, state: "active" } : each)));
    calls[0]!.done({} as ReloadResult);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await settled();
    expect(box.checked).toBe(false);
    expect(calls.map((each) => each.what)).toEqual([
      { id: LOOK_PLUGINS.diagrams, enabled: true },
      { id: LOOK_PLUGINS.diagrams, enabled: false },
    ]);
  });
});
