// @vitest-environment happy-dom
import { island, root, view } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { panelsOf } from "../src/lazy.ts";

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

describe("the devtools' own panels", () => {
  it("load their views again when a panel is drawn after a load that failed", async () => {
    const faults: unknown[] = [];
    let loads = 0;
    let fail = true;
    const Routes = view<{ readonly title: string }>("FakeRoutes", (h, props) => h.p.class("routes").children(props.title));
    // Made as the plugin's setup makes it: a failed load is that owner's fault.
    const panelOf = root(
      () =>
        panelsOf(async () => {
          loads++;
          if (fail) throw new Error("chunk failed");
          return { Routes } as never;
        }),
      (error) => faults.push(error),
    );
    const panel = panelOf("Routes", { title: "every route" } as never);
    const first = drawIn(panel);
    await vi.waitFor(() => expect(faults.map(String)).toEqual(["Error: chunk failed"]));
    expect(first.element.querySelector(".routes")).toBeNull();
    // Shown again (another tab, then this one), it loads again.
    first.dispose();
    fail = false;
    const second = drawIn(panel);
    await vi.waitFor(() => expect(second.element.querySelector(".routes")?.textContent).toBe("every route"));
    expect(loads).toBe(2);
  });
});
