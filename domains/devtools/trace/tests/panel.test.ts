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
});
