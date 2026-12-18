// @vitest-environment happy-dom
import { island, root, view } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lazyPanel } from "../src/web.ts";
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
