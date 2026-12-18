// @vitest-environment happy-dom
import { ReleaseChannels } from "@lemma/release";
import type { ReleaseStatus } from "@lemma/release";
import { SettingRowPart } from "@lemma/look";
import type { SettingRowProps } from "@lemma/look";
import { SettingsGroups, SettingsSections } from "@lemma/settings";
import { extendWebPlugin, island, providePageSlots, root, view } from "@lemma/web";
import type { Slot, SlotsService } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/web.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
  document.body.innerHTML = "";
  providePageSlots(undefined);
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
/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

/** Setting rows drawn plainly: what the kit would draw. */
const PlainRow = view<SettingRowProps>("PlainRow", (h, props) =>
  h.div.class("row").children(h.strong(props.title), h.p(props.description ?? ""), props.children),
);
const withRows = () => {
  const item = { id: "row", component: PlainRow };
  providePageSlots({
    list: () => [],
    first: (slot: Slot<any>) => (slot.name === SettingRowPart.name ? item : undefined),
    fail: () => undefined,
  } as unknown as SlotsService);
};

const statusOf = (newer: boolean): ReleaseStatus =>
  ({
    build: { version: "1.0.0", kind: "release", installer: "script", update: "lemma update" },
    updatable: true,
    channel: "stable",
    newer,
    ...(newer ? { newest: "1.1.0" } : { newest: "1.0.0" }),
  }) as unknown as ReleaseStatus;

/** Runs the web half's setup over fakes; each call waits in `calls` for the test to answer it, and `tick` runs its timer. */
const start = () => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any[]>();
  const calls: { readonly channel: unknown; readonly done: (value: unknown) => void }[] = [];
  const timers: (() => unknown)[] = [];
  const services = {
    slots: { add: (slot: Slot<any>, item: any) => (added.set(slot.name, [...(added.get(slot.name) ?? []), item]), () => {}) },
    client: {
      connected: () => true,
      onConnect: (sync: () => void) => (sync(), () => {}),
      channel: {
        call: (channel: unknown) => {
          const answer = deferred<unknown>();
          calls.push({ channel, done: answer.resolve });
          return answer.promise;
        },
      },
    },
    notify: { report: () => {}, toast: () => 0 },
    host: { list: () => [], setConfig: async () => ({}) },
  };
  const context = {
    id: "release.updates",
    onCleanup: () => {},
    every: (_ms: number, fn: () => unknown) => (timers.push(fn), () => {}),
    after: () => () => {},
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void fn(...args),
  };
  root((dispose) => {
    ends.push(dispose);
    definition.setup(services, context);
  });
  const badge = () => added.get(SettingsSections.name)![0].badge() as string | undefined;
  const entries = () => added.get(SettingsGroups.name)![0].entries() as readonly { readonly view: unknown }[];
  return { calls, badge, entries, tick: () => timers.forEach((fn) => fn()) };
};

describe("Settings › About", () => {
  it("keeps what a check found over the status asked for before it, and asks for none while it checks", async () => {
    withRows();
    const { calls, badge, entries, tick } = start();
    await vi.waitFor(() => expect(calls.map((call) => call.channel)).toEqual([ReleaseChannels.status]));
    calls[0]!.done(statusOf(false));
    await vi.waitFor(() => expect(entries().length).toBeGreaterThan(0));
    const element = document.createElement("div");
    document.body.append(element);
    ends.push(island(entries()[0]!.view, {}, element).dispose);
    const check = () => [...element.querySelectorAll("button")].find((button) => button.textContent === "Check for updates") as HTMLButtonElement;
    await vi.waitFor(() => expect(check()).toBeDefined());
    // The timer asks what the host's last check found; before it answers, a check is asked for.
    tick();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    check().click();
    await vi.waitFor(() => expect(calls.map((call) => call.channel)).toEqual([ReleaseChannels.status, ReleaseChannels.status, ReleaseChannels.check]));
    tick();
    await settled();
    expect(calls).toHaveLength(3);
    calls[2]!.done(statusOf(true));
    await vi.waitFor(() => expect(badge()).toBe("Update"));
    calls[1]!.done(statusOf(false));
    await settled();
    expect(badge()).toBe("Update");
  });
});
