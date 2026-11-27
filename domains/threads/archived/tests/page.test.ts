// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SessionInfo } from "@lemma/sessions";
import type { ThreadsService } from "@lemma/threads";
import type { WorkspaceService } from "@lemma/workspace/web";
import { get, island, root, set, state } from "@lemma/web";
import type { SlotsService } from "@lemma/web";
import { archivedOf } from "../src/archived.ts";
import { createSelection, makeArchivedPage } from "../src/page.ts";
import type { Deps } from "../src/page.ts";

const islands: { readonly dispose: () => void }[] = [];
const roots: (() => void)[] = [];
afterEach(() => {
  for (const each of islands.splice(0)) each.dispose();
  for (const dispose of roots.splice(0)) dispose();
  document.body.innerHTML = "";
});

const thread = (id: string, updatedAt: number, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  cwd: "/repo",
  createdAt: 0,
  updatedAt,
  lastSeq: 1,
  archived: true,
  title: `Thread ${id}`,
  ...extra,
});

const drawPage = (sessions: readonly SessionInfo[]) => {
  const list = state(sessions);
  const opened: string[] = [];
  const deps: Deps = root((dispose) => {
    roots.push(dispose);
    return {
      plugin: {
        action:
          <A extends unknown[]>(_name: string, run: (...args: A) => unknown) =>
          (...args: A) =>
            void run(...args),
      } as never,
      threads: {
        list: () => get(list),
        running: () => [],
        href: (id: string) => `/t/${id}`,
        select: async (id: string) => void opened.push(id),
        preload: () => {},
        mark: async () => {},
        remove: async () => {},
      } as unknown as ThreadsService,
      workspace: { place: () => undefined } as unknown as WorkspaceService,
      slots: { list: () => [] } as unknown as SlotsService,
      now: () => 10_000,
      projectOf: () => "/repo",
      projectName: () => "repo",
      text: (session) => session.title ?? "",
      query: () => "",
      setQuery: () => {},
      project: () => undefined,
      setProject: () => {},
      shown: () => archivedOf(get(list)),
      selection: createSelection(),
      askDelete: () => {},
    };
  });
  const element = document.createElement("div");
  document.body.append(element);
  islands.push(
    island(
      root(() => makeArchivedPage(deps)),
      {},
      element,
    ),
  );
  return { element, list, deps, opened };
};

describe("Settings › Archived", () => {
  test("says what archiving is with none archived, then lists one archived, which the keys and a click select", async () => {
    const { element, list, deps, opened } = drawPage([]);
    await vi.waitFor(() => expect(element.querySelector(".archived-empty h2")?.textContent).toBe("No archived threads"));
    set(list, [thread("a", 5_000), thread("b", 4_000)]);
    await vi.waitFor(() => expect(element.querySelectorAll("[data-archived-row]").length).toBe(2));
    expect(element.querySelector(".archived-empty")).toBeNull();
    expect(element.querySelector(".archived-count")?.textContent).toBe("2 threads");
    expect(element.querySelector(".archived-title")?.textContent).toBe("Thread a");
    // Down from the search goes to the first row's checkbox.
    const search = element.querySelector<HTMLInputElement>("input[type=search]")!;
    search.focus();
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(element.querySelector('[data-archived-row="a"] [data-nav=check]'));
    // A click on the checkbox selects its row; with Shift on the next, the run to it.
    element.querySelector<HTMLButtonElement>('[data-archived-row="a"] [data-nav=check]')!.click();
    await vi.waitFor(() => expect(element.querySelector(".archived-chosen")?.textContent).toBe("1 selected"));
    element.querySelector('[data-archived-row="b"] [data-nav=check]')!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    await vi.waitFor(() => expect([...deps.selection.selected()]).toEqual(["a", "b"]));
    await vi.waitFor(() => expect(element.querySelector(`[data-archived-row="b"]`)?.classList.contains("selected")).toBe(true));
    // A plain click on its title opens it.
    element.querySelector<HTMLAnchorElement>('[data-archived-row="b"] .archived-title')!.click();
    expect(opened).toEqual(["b"]);
  });
});
