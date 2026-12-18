// @vitest-environment happy-dom
import { Layers } from "@lemma/frame";
import { SearchListPart } from "@lemma/look";
import type { SearchListProps } from "@lemma/look";
import { extendWebPlugin, get, island, providePageSlots, registry, root, set, state, view } from "@lemma/web";
import type { Slot, SlotsService } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/index.ts";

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

/** A search list drawn plainly, each option a button that picks it: what the kit would draw. */
const PlainList = view<SearchListProps>("PlainList", (h, props) =>
  h.div.class("plain-list").children(
    props.rows.map((row) =>
      row.type === "option"
        ? h.button
            .class("row")
            .on("click", () => (props.onPick(row.index, false), undefined))
            .children(row.content(h))
        : null,
    ),
  ),
);

/** Runs the plugin's setup over fakes and draws its layer; each open of a folder waits in `opens` for the test. */
const start = () => {
  providePageSlots({
    list: () => [],
    first: (slot: Slot<any>) => (slot.name === SearchListPart.name ? { id: "list", component: PlainList } : undefined),
    fail: () => undefined,
  } as unknown as SlotsService);
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any[]>();
  const dialog = state<string | undefined>(undefined);
  const opens: { readonly path: string; readonly done: (opened: boolean) => void; readonly fail: (error: unknown) => void }[] = [];
  const services = {
    client: { channel: { call: async () => ({ parent: "/home/me", entries: [], truncated: false }) } },
    workspace: {
      open: (path: string) => {
        const answer = deferred<boolean>();
        opens.push({ path, done: answer.resolve, fail: answer.reject });
        return answer.promise;
      },
    },
    notify: { report: () => {}, toast: () => 0 },
    dialogs: { current: () => get(dialog), open: (id: string | undefined) => set(dialog, id) },
    slots: { add: (slot: Slot<any>, item: any) => (added.set(slot.name, [...(added.get(slot.name) ?? []), item]), () => {}) },
  };
  const context = { id: "workspace.add-project", onCleanup: () => {}, after: () => () => {} };
  root((dispose) => {
    ends.push(dispose);
    definition.setup(services, context);
  });
  const element = document.createElement("div");
  document.body.append(element);
  ends.push(island(added.get(Layers.name)![0].component, {}, element).dispose);
  /** The first row, "Open ~/" once the folders are listed. */
  const here = () => element.querySelector(".row") as HTMLButtonElement | null;
  return { dialog, opens, here };
};

describe("the Add project dialog", () => {
  it("lets go of what it held once it closes", async () => {
    const { dialog, here } = start();
    const nodes = () => registry.getNodes().size;
    const before = nodes();
    set(dialog, "add-project");
    await vi.waitFor(() => expect(here()).not.toBeNull());
    set(dialog, undefined);
    await vi.waitFor(() => expect(here()).toBeNull());
    // The registry drops a node a task after its last reader goes.
    await vi.waitFor(() => expect(nodes()).toBe(before));
  });

  it("can open a folder again after opening one failed", async () => {
    const { dialog, opens, here } = start();
    set(dialog, "add-project");
    await vi.waitFor(() => expect(here()).not.toBeNull());
    here()!.click();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    opens[0]!.fail(new Error("host gone"));
    await settled();
    here()!.click();
    await vi.waitFor(() => expect(opens).toHaveLength(2));
  });

  it("closes only itself when a folder it opened answers after it closed", async () => {
    const { dialog, opens, here } = start();
    set(dialog, "add-project");
    await vi.waitFor(() => expect(here()).not.toBeNull());
    here()!.click();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    // Closed with Escape, and another dialog opened, before the folder opens.
    set(dialog, "settings");
    opens[0]!.done(true);
    await settled();
    expect(get(dialog)).toBe("settings");
  });
});
