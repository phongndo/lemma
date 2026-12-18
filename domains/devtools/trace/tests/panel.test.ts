// @vitest-environment happy-dom
import { TraceChannels } from "@lemma/devtools";
import { island, registry, root, signal } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TracePanel } from "../src/panel.ts";
import type { Deps, Mode, PanelState, Which } from "../src/web.ts";

afterEach(() => {
  document.body.innerHTML = "";
});

/** The plugin's panel state, made as its setup makes it, outside the panel. */
const panelState = (): PanelState => {
  let made!: PanelState;
  root(() => {
    const [which, setWhich] = signal<Which>("host");
    const [mode, setMode] = signal<Mode>("spans");
    const [query, setQuery] = signal("");
    made = { which, setWhich, mode, setMode, query, setQuery };
  });
  // Read once, as the plugin's own: a page-lived atom is in the registry from its first read.
  made.which();
  made.mode();
  made.query();
  return made;
};

const span = { id: "a", traceId: "t", name: "agent.turn", start: 0, ms: 1, status: "ok", attributes: {} };

describe("the Trace panel", () => {
  it("lets go of what it held once it is no longer drawn", async () => {
    const state = panelState();
    const deps = {
      state,
      client: {
        channel: { call: async (channel: unknown) => (channel === TraceChannels.spans ? [span] : []) },
        follow: () => () => {},
      },
      page: { spans: () => [], changes: () => [], subscribe: () => () => {} },
      devtools: { show: () => {}, subject: () => undefined },
      router: { href: () => "#" },
      host: { list: () => [] },
      web: { list: () => [] },
      plugin: { action: (_name: string, fn: () => unknown) => () => void fn() },
    } as unknown as Deps;
    const nodes = () => registry.getNodes().size;
    const before = nodes();
    const element = document.createElement("div");
    document.body.append(element);
    const drawn = island(TracePanel, { deps }, element);
    await vi.waitFor(() => expect(element.textContent).toContain("agent.turn"));
    drawn.dispose();
    // The registry drops a node a task after its last reader goes.
    await vi.waitFor(() => expect(nodes()).toBe(before));
  });

  it("draws an open trace's rows again only for a batch that changes that trace", async () => {
    // A row reads its span's plugin as it is drawn: how many times the spans under the root were read is how many rows were drawn.
    let reads = 0;
    const counted = (attributes: Record<string, string>) =>
      new Proxy(attributes, {
        get: (target, key) => {
          if (key === "plugin.id") reads++;
          return Reflect.get(target, key);
        },
      });
    const under = Array.from({ length: 30 }, (_, index) => ({
      id: `c${index}`,
      traceId: "t",
      parentId: "r",
      name: `child.${index}`,
      start: index,
      ms: 1,
      status: "ok",
      attributes: counted({ "plugin.id": "tools.bash" }),
    }));
    let heard!: (spans: readonly unknown[]) => void;
    const deps = {
      state: panelState(),
      client: {
        channel: { call: async (channel: unknown) => (channel === TraceChannels.spans ? [{ ...span, id: "r" }, ...under] : []) },
        follow: (_channel: unknown, _params: unknown, hear: (spans: readonly unknown[]) => void) => ((heard = hear), () => {}),
      },
      page: { spans: () => [], changes: () => [], subscribe: () => () => {} },
      devtools: { show: () => {}, subject: () => undefined },
      router: { href: () => "#" },
      host: { list: () => [] },
      web: { list: () => [] },
      plugin: { action: (_name: string, fn: () => unknown) => () => void fn() },
    } as unknown as Deps;
    const element = document.createElement("div");
    document.body.append(element);
    const drawn = island(TracePanel, { deps }, element);
    const rows = () => element.querySelectorAll('table[aria-label="Spans"] tbody tr[data-row]').length;
    const row = await vi.waitFor(() => {
      const found = element.querySelector<HTMLElement>('tr[data-key="r"] td');
      expect(found).not.toBeNull();
      return found!;
    });
    row.click();
    await vi.waitFor(() => expect(rows()).toBe(31));
    reads = 0;
    heard([{ ...span, id: "other", traceId: "u", start: 100 }]);
    await vi.waitFor(() => expect(rows()).toBe(32));
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(reads).toBe(0);
    // A span that ends under the open trace changes it: its rows are drawn again, the new one with them.
    heard([{ ...under[0]!, id: "c-late", name: "child.late", start: 50, attributes: counted({ "plugin.id": "tools.bash" }) }]);
    await vi.waitFor(() => expect(rows()).toBe(33));
    expect(reads).toBeGreaterThan(0);
    drawn.dispose();
  });
});
