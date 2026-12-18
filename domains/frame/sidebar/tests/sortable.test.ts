import { describe, expect, test, vi } from "vitest";
import { root } from "@lemma/web";
import { createSorter } from "../src/sortable.ts";
import type { SortHandlers, Sorter } from "../src/sortable.ts";

const handlers = (): SortHandlers => ({ list: () => undefined, start: () => {}, above: () => undefined, over: () => {}, end: () => {} });

/** A loaded drag and drop that records what attaches and detaches. */
const fake = () => {
  const log: string[] = [];
  const sorter: Sorter = {
    item: (id) => () => (log.push(`attach ${id}`), () => void log.push(`detach ${id}`)),
    zone: (id) => () => (log.push(`attach zone ${id}`), () => void log.push(`detach zone ${id}`)),
    list: () => (log.push("attach list"), () => void log.push("detach list")),
    destroy: () => void log.push("destroy"),
  };
  return { log, sorter };
};

/** A load that lands or fails when the test says. */
const deferred = () => {
  let resolve!: (sorter: Sorter) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<{ readonly createDndSorter: () => Sorter }>((ok, fail) => {
    resolve = (sorter) => ok({ createDndSorter: () => sorter });
    reject = fail;
  });
  return { load: () => promise, resolve, reject };
};

/** The sorter hands elements on without reading them. */
const element = () => ({}) as HTMLElement;

describe("the sorter's load", () => {
  test("what attaches before it lands attaches then, in order; what detaches first never does", async () => {
    const { log, sorter } = fake();
    const load = deferred();
    const sorted = createSorter(handlers, load.load);
    sorted.item("a", false)(element());
    const gone = sorted.item("b", false)(element());
    sorted.list(element());
    gone();
    load.resolve(sorter);
    await vi.waitFor(() => expect(log).toEqual(["attach a", "attach list"]));
    // Once loaded, an attach is at once.
    const detach = sorted.item("c", false)(element());
    detach();
    expect(log).toEqual(["attach a", "attach list", "attach c", "detach c"]);
  });

  test("a failed load is reported once, and later rows attach nothing", async () => {
    const load = deferred();
    const onError = vi.fn();
    const sorted = root(() => createSorter(handlers, load.load), onError);
    sorted.item("a", false)(element());
    load.reject(new Error("chunk"));
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(() => sorted.item("b", false)(element())()).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  test("a list gone before the load lands never makes its drag and drop", async () => {
    const { log, sorter } = fake();
    const load = deferred();
    const sorted = createSorter(handlers, load.load);
    sorted.item("a", false)(element());
    sorted.destroy();
    load.resolve(sorter);
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual([]);
    sorted.item("b", false)(element());
    expect(log).toEqual([]);
  });
});
