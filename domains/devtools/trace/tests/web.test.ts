// @vitest-environment happy-dom
import { TRACE_PANEL } from "@lemma/devtools/web";
import type { AskedSubject, DevtoolsService } from "@lemma/devtools/web";
import { island, root, signal, view } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { followAsks, lazyPanel } from "../src/web.ts";
import type { Deps } from "../src/web.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
  document.body.innerHTML = "";
});

const drawIn = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  const drawn = island(component, {}, element);
  ends.push(drawn.dispose);
  return { element, dispose: drawn.dispose };
};

/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

describe("the subjects the Trace panel is asked", () => {
  /** The devtools as the dock provides them: each ask of a panel is its last, with the next `seq`. */
  const devtools = (withAsked: boolean) => {
    const [asks, setAsks] = signal<Readonly<Record<string, AskedSubject>>>({});
    let seq = 0;
    const service = {
      show: (panel: string, subject: string) => setAsks((now) => ({ ...now, [panel]: { subject, seq: ++seq } })),
      subject: (panel: string) => asks()[panel]?.subject,
      ...(withAsked ? { asked: (panel: string) => asks()[panel] } : {}),
    };
    return service as unknown as DevtoolsService & { readonly show: (panel: string, subject: string) => void };
  };

  it("are taken as they are asked, the same one asked again included, and asks of other panels are not", async () => {
    const shown = devtools(true);
    const taken: string[] = [];
    root(() => followAsks(shown, (subject) => taken.push(subject)));
    shown.show(TRACE_PANEL, "turn:2");
    await vi.waitFor(() => expect(taken).toEqual(["turn:2"]));
    shown.show(TRACE_PANEL, "turn:2");
    await vi.waitFor(() => expect(taken).toEqual(["turn:2", "turn:2"]));
    shown.show("devtools.plugins", "web:look.kit");
    await settled();
    expect(taken).toEqual(["turn:2", "turn:2"]);
  });

  it("are taken when they change, from a provider that lacks asked", async () => {
    const shown = devtools(false);
    const taken: string[] = [];
    root(() => followAsks(shown, (subject) => taken.push(subject)));
    shown.show(TRACE_PANEL, "turn:2");
    await vi.waitFor(() => expect(taken).toEqual(["turn:2"]));
    shown.show("devtools.plugins", "web:look.kit");
    shown.show(TRACE_PANEL, "tool:call-1");
    await vi.waitFor(() => expect(taken).toEqual(["turn:2", "tool:call-1"]));
  });
});

describe("the Trace panel's code", () => {
  it("loads again when the panel is drawn after a load that failed", async () => {
    const faults: unknown[] = [];
    let loads = 0;
    let fail = true;
    const TracePanel = view<{ readonly deps: Deps }>("FakeTracePanel", (h) => h.p.class("trace").children("the trace"));
    // Made as the plugin's setup makes it: a failed load is that owner's fault.
    const panel = root(
      () =>
        lazyPanel({} as Deps, async () => {
          loads++;
          if (fail) throw new Error("chunk failed");
          return { TracePanel } as never;
        }),
      (error) => faults.push(error),
    );
    const first = drawIn(panel);
    await vi.waitFor(() => expect(faults.map(String)).toEqual(["Error: chunk failed"]));
    expect(first.element.querySelector(".trace")).toBeNull();
    // Shown again (another tab, then this one), it loads again.
    first.dispose();
    fail = false;
    const second = drawIn(panel);
    await vi.waitFor(() => expect(second.element.querySelector(".trace")?.textContent).toBe("the trace"));
    expect(loads).toBe(2);
  });
});
