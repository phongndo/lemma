// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EventData } from "@lemma/sessions";
import { ThreadCard } from "@lemma/threads";
import { assistant, branch, usage, user } from "@lemma/threads/testing";
import { extendWebPlugin, get, island, root, set, state } from "@lemma/web";
import type { Slot } from "@lemma/web";
import plugin from "../src/web.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
  document.body.innerHTML = "";
});

const answer = (input: number, output: number): EventData => ({ type: "message", message: assistant([], { usage: usage(input, output) }) });

/** Runs the web half's setup over fakes; the open thread's branch is `events`, and `reads` counts its reads. */
const start = () => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any>();
  const events = state(branch(user("a"), answer(1000, 20)));
  const reads = vi.fn(() => get(events));
  const services = {
    threads: { branch: reads },
    models: { selected: () => ({ name: "Model", contextWindow: 10_000 }) },
    slots: { add: (slot: Slot<any>, item: any) => (added.set(`${slot.name}:${item.id}`, item), () => {}) },
    webPlugins: { list: () => [] },
    notify: { report: () => {}, toast: () => 0 },
  };
  const context = { id: "context.compaction", config: { at: 0.8 }, onCleanup: () => {} };
  root((dispose) => {
    ends.push(dispose);
    definition.setup(services, context);
  });
  return { row: added.get(`${ThreadCard.name}:context`), events, reads };
};

describe("the context row", () => {
  it("measures the branch only while it is drawn", async () => {
    const { row, events, reads } = start();
    reads.mockClear();
    // The thread card is closed: a new event costs no pass over the branch.
    set(events, branch(user("a"), answer(2000, 20)));
    expect(reads).not.toHaveBeenCalled();
    const element = document.createElement("div");
    document.body.append(element);
    const drawn = island(row.component, {}, element);
    await vi.waitFor(() => expect(element.textContent).toContain("20%"));
    set(events, branch(user("a"), answer(3000, 20)));
    await vi.waitFor(() => expect(element.textContent).toContain("30%"));
    drawn.dispose();
    reads.mockClear();
    set(events, branch(user("a"), answer(4000, 20)));
    expect(reads).not.toHaveBeenCalled();
  });
});
