// @vitest-environment happy-dom
import type { PluginStatus, ReloadResult } from "@lemma/contracts";
import { SectionIds, SettingsSections } from "@lemma/settings";
import { extendWebPlugin, get, island, root, set, state } from "@lemma/web";
import type { Slot } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/index.ts";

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
  const promise = new Promise<A>((yes) => (resolve = yes));
  return { promise, resolve };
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

/** Runs the plugin's setup over fakes: host plugins `hosted`, and calls a test answers through `restart` and `setEnabled`. */
const start = (hosted: readonly PluginStatus[]) => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any[]>();
  const list = state<readonly PluginStatus[]>(hosted);
  const params = state<Readonly<Record<string, string>>>({});
  const restarts: { readonly id: string; readonly done: (value: void) => void }[] = [];
  const toggles: { readonly id: string; readonly enabled: boolean; readonly done: (value: ReloadResult) => void }[] = [];
  const pluginsOf = (entries: () => readonly PluginStatus[]) => ({
    list: entries,
    runtime: () => [],
    refresh: async () => {},
    restart: (target: PluginStatus) => {
      const call = deferred<void>();
      restarts.push({ id: target.id, done: call.resolve });
      return call.promise;
    },
    setEnabled: (target: PluginStatus, enabled: boolean) => {
      const call = deferred<ReloadResult>();
      toggles.push({ id: target.id, enabled, done: call.resolve });
      return call.promise;
    },
    setConfig: async () => ({}) as ReloadResult,
  });
  const services = {
    client: { info: () => undefined },
    notify: { toast: () => 0, report: () => {} },
    settings: {
      section: () => SectionIds.plugins,
      params: () => get(params),
      setParams: (patch: Record<string, string | undefined>) =>
        set(params, (now) => Object.fromEntries(Object.entries({ ...now, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined))),
      open: () => {},
    },
    slots: {
      add: (slot: Slot<any>, item: any) => (added.set(slot.name, [...(added.get(slot.name) ?? []), item]), () => {}),
      list: (slot: Slot<any>) => added.get(slot.name) ?? [],
    },
    host: { ...pluginsOf(() => get(list)), reload: async () => ({}) as ReloadResult, edit: async () => ({}) as ReloadResult },
    webPlugins: { ...pluginsOf(() => []), files: () => [], routes: () => [], problems: () => [], safe: false, contracts: {} },
  };
  const context = {
    id: "settings.plugins",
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
  const section = added.get(SettingsSections.name)!.find((item) => item.id === SectionIds.plugins);
  return { section, restarts, toggles, list };
};

const rowOf = (element: HTMLElement, id: string) => element.querySelector<HTMLElement>(`[data-key="host:${id}"]`)!;
const buttonIn = (element: ParentNode, text: string) =>
  [...element.querySelectorAll("button")].find((button) => button.textContent === text) as HTMLButtonElement;

describe("Settings › Plugins", () => {
  it("starts no change while another runs, and keeps the page locked until the one running ends", async () => {
    // Turning agent off stops gateway, so it asks first; notes failed, so its row has Restart.
    const { section, restarts, toggles } = start([
      status("agent", { provides: ["lemma/Agent"] }),
      status("gateway", { requires: ["lemma/Agent"] }),
      status("notes", { state: "failed", fault: { phase: "activate", message: "boom" } }),
    ]);
    const element = mount(section.body);
    await vi.waitFor(() => expect(rowOf(element, "agent")).not.toBeNull());
    // Asked to turn agent off: the page asks first.
    const agentSwitch = rowOf(element, "agent").querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    agentSwitch.checked = false;
    agentSwitch.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector(".plugin-confirm")).not.toBeNull());
    // Meanwhile notes restarts.
    buttonIn(rowOf(element, "notes"), "Restart").click();
    await vi.waitFor(() => expect(restarts.map((call) => call.id)).toEqual(["notes"]));
    await vi.waitFor(() => expect(agentSwitch.disabled).toBe(true));
    // The question's answer starts nothing while the restart runs.
    buttonIn(element.querySelector(".plugin-confirm")!, "Turn off").click();
    await Promise.resolve();
    expect(toggles).toEqual([]);
    // The restart ending unlocks the page, and the answer can be given then.
    restarts[0]!.done();
    await vi.waitFor(() => expect(agentSwitch.disabled).toBe(false));
    buttonIn(element.querySelector(".plugin-confirm")!, "Turn off").click();
    await vi.waitFor(() => expect(toggles.map((call) => [call.id, call.enabled])).toEqual([["agent", false]]));
    await vi.waitFor(() => expect(buttonIn(rowOf(element, "notes"), "Restart").disabled).toBe(true));
    toggles[0]!.done({} as ReloadResult);
    await vi.waitFor(() => expect(buttonIn(rowOf(element, "notes"), "Restart").disabled).toBe(false));
  });
});
