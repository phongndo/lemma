// @vitest-environment happy-dom
import type { RouterService } from "@lemma/web";
import { root } from "@lemma/web";
import { afterEach, describe, expect, test } from "vitest";
import { createPages } from "../src/pages.ts";
import type { DrawnPage } from "../src/pages.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
  localStorage.clear();
});

/** The pages over a thread's chat, their timers held to be run by hand. */
const start = () => {
  const timers: (() => void)[] = [];
  const router = { matchOf: () => ({ params: { id: "t1" } }), navigate: () => {} } as unknown as RouterService;
  const pages = root((dispose) => {
    ends.push(dispose);
    return createPages({ router, after: (_ms, run) => void timers.push(run), listen: () => {} });
  });
  return { pages, timers };
};

const page = (key: string): DrawnPage => ({ key, page: { html: `<p>${key}</p>`, title: key } as DrawnPage["page"] });

describe("a page opened in the pane", () => {
  test("waits for a tab its whole time from its own open, whatever an earlier open's time does", () => {
    const { pages, timers } = start();
    pages.openInPane(page("a"));
    // Opened again before the first open's time is up: the wait starts again.
    pages.openInPane(page("a"));
    timers[0]!();
    expect(pages.pending()).toBe("a");
    timers[1]!();
    expect(pages.pending()).toBeUndefined();
  });

  test("taken by a tab and opened again, is not let go by the first open's time", () => {
    const { pages, timers } = start();
    pages.openInPane(page("a"));
    pages.showInTab("tab-1");
    expect(pages.pending()).toBeUndefined();
    pages.openInPane(page("a"));
    timers[0]!();
    expect(pages.pending()).toBe("a");
  });

  test("let go when its time is up, though another page opened since", () => {
    const { pages, timers } = start();
    pages.openInPane(page("a"));
    pages.openInPane(page("b"));
    timers[0]!();
    expect(pages.pending()).toBe("b");
    timers[1]!();
    expect(pages.pending()).toBeUndefined();
  });
});
