// @vitest-environment happy-dom
import type { InspectorInfo } from "@lemma/contracts";
import { get, island, root, set, state } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INSPECTORS_PANEL, kernelPanels } from "../src/kernel.ts";
import type { Deps } from "../src/kernel.ts";
import { InspectorsPanel } from "../src/kernel-views.ts";
import { panelsOf } from "../src/lazy.ts";

const ends: (() => void)[] = [];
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
/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

const INSPECTORS: readonly InspectorInfo[] = [
  { id: "alpha", title: "Alpha", source: "plugin.alpha" },
  { id: "beta", title: "Beta", source: "plugin.beta" },
] as readonly InspectorInfo[];

/** Draws the panel over fakes; each read waits in `reads` for the test to answer it, and `subject` picks the inspector. */
const draw = () => {
  const subject = state<string | undefined>(undefined);
  const reads: { readonly id: string; readonly done: (value: unknown) => void; readonly fail: (error: unknown) => void }[] = [];
  const deps = {
    devtools: { subject: () => get(subject), show: () => {} },
    client: {
      inspect: (id: string) => {
        const answer = deferred<unknown>();
        reads.push({ id, done: answer.resolve, fail: answer.reject });
        return answer.promise;
      },
    },
    plugin: { every: () => () => {}, action: (_name: string, fn: () => unknown) => () => fn() },
  } as unknown as Deps;
  const element = document.createElement("div");
  document.body.append(element);
  ends.push(island(InspectorsPanel, { deps, listed: () => ({ _tag: "Loaded", seq: 1, value: INSPECTORS }) as const }, element).dispose);
  const title = () => element.querySelector(".dt-details-title strong")?.textContent;
  const body = () => element.querySelector(".dt-side-body")?.textContent ?? "";
  const refresh = () => [...element.querySelectorAll("button")].find((button) => button.textContent === "Refresh")!.click();
  return { subject, reads, title, body, refresh };
};

describe("the Inspectors panel", () => {
  it("shows only the snapshot of the inspector it is titled with", async () => {
    const { subject, reads, title, body } = draw();
    await vi.waitFor(() => expect(reads.map((read) => read.id)).toEqual(["alpha"]));
    reads[0]!.done({ from: "alpha's snapshot" });
    await vi.waitFor(() => expect(body()).toContain("alpha's snapshot"));
    set(subject, "beta");
    await vi.waitFor(() => expect(reads.map((read) => read.id)).toEqual(["alpha", "beta"]));
    expect(title()).toBe("Beta");
    expect(body()).not.toContain("alpha's snapshot");
    expect(body()).toContain("Reading…");
    reads[1]!.done({ from: "beta's snapshot" });
    await vi.waitFor(() => expect(body()).toContain("beta's snapshot"));
    // Back to Alpha: what it showed before shows while it is read again, and Beta's never does.
    set(subject, "alpha");
    await vi.waitFor(() => expect(reads).toHaveLength(3));
    expect(title()).toBe("Alpha");
    expect(body()).toContain("alpha's snapshot");
    expect(body()).not.toContain("beta's snapshot");
  });

  it("keeps a failure shown while it reads again, until the read answers", async () => {
    const { reads, body, refresh } = draw();
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    reads[0]!.fail(new Error("plugin stopped"));
    await vi.waitFor(() => expect(body()).toContain("It failed: plugin stopped"));
    refresh();
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    await settled();
    expect(body()).toContain("It failed: plugin stopped");
    reads[1]!.done({ from: "alpha's snapshot" });
    await vi.waitFor(() => expect(body()).toContain("alpha's snapshot"));
  });

  it("says the list of inspectors failed, and keeps saying so while it is listed again, until it is", async () => {
    const lists: { readonly done: (value: readonly InspectorInfo[]) => void; readonly fail: (error: unknown) => void }[] = [];
    const host = state<readonly unknown[]>([]);
    const deps = {
      lists: { web: () => [], host: () => get(host) },
      devtools: { subject: () => undefined, show: () => {} },
      client: {
        inspectors: () => {
          const answer = deferred<readonly InspectorInfo[]>();
          lists.push({ done: answer.resolve, fail: answer.reject });
          return answer.promise;
        },
        inspect: () => new Promise(() => {}),
      },
      plugin: { every: () => () => {}, action: (_name: string, fn: () => unknown) => () => fn() },
    } as unknown as Deps;
    // Made as the dock's setup makes them, the panel's view loaded as it is drawn.
    const panels = root(() => kernelPanels(panelsOf(), deps));
    const panel = panels.find((item) => item.id === INSPECTORS_PANEL)!;
    const element = document.createElement("div");
    document.body.append(element);
    ends.push(island(panel.component, {}, element).dispose);
    const list = () => element.querySelector('table[aria-label="Inspectors"] tbody')?.textContent ?? "";
    await vi.waitFor(() => expect(list()).toContain("Listing the inspectors…"));
    await vi.waitFor(() => expect(lists).toHaveLength(1));
    lists[0]!.fail(new Error("host gone"));
    await vi.waitFor(() => expect(list()).toContain("Listing them failed: host gone"));
    // The host's plugins change: it lists them again, and the failure shows until the list comes.
    set(host, [{}]);
    await vi.waitFor(() => expect(lists).toHaveLength(2));
    await settled();
    expect(list()).toContain("Listing them failed: host gone");
    lists[1]!.done(INSPECTORS);
    await vi.waitFor(() => expect(list()).toContain("Alpha"));
    expect(panel.snapshot?.()).toEqual(INSPECTORS);
  });
});
