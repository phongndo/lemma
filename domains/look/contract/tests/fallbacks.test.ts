// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { get, island, set, state, view } from "@lemma/web";
import type { Island } from "@lemma/web";
import { PopoverFallback } from "../src/fallbacks.ts";

const drawn: Island<any>[] = [];
afterEach(() => {
  for (const made of drawn.splice(0)) made.dispose();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("the fallback popover", () => {
  test("its controller opens it as its props say now, not as they said when it first drew", async () => {
    // The browser's own popover, which happy-dom lacks: what opens it is counted.
    const shown: string[] = [];
    Object.assign(HTMLElement.prototype, { showPopover: () => {}, hidePopover: () => {} });
    vi.spyOn(HTMLElement.prototype, "showPopover").mockImplementation(function (this: HTMLElement) {
      shown.push(this.id);
    });
    const disabled = state(true);
    let handle: { readonly open: () => void; readonly close: () => void } | undefined;
    const Host = view("Host", (h) =>
      PopoverFallback(h, {
        props: {
          label: "More",
          trigger: "⋯",
          disabled: get(disabled),
          controller: (given) => (handle = given),
          children: () => null,
        },
      }),
    );
    const element = document.createElement("div");
    document.body.append(element);
    drawn.push(island(Host, {}, element));
    await vi.waitFor(() => expect(handle).toBeDefined());
    const button = () => element.querySelector("button")!;
    handle!.open();
    expect(shown).toEqual([]);
    set(disabled, false);
    await vi.waitFor(() => expect(button().disabled).toBe(false));
    handle!.open();
    expect(shown).toHaveLength(1);
    set(disabled, true);
    await vi.waitFor(() => expect(button().disabled).toBe(true));
    handle!.open();
    expect(shown).toHaveLength(1);
  });
});
