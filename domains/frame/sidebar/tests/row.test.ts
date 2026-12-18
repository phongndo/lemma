// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SessionInfo } from "@lemma/sessions";
import type { SidebarRowProps } from "@lemma/threads";
import { island, set, state, get, view } from "@lemma/web";
import { makeThreadRow } from "../src/row.ts";

const islands: { readonly dispose: () => void }[] = [];
const mount = (component: unknown, props: unknown = {}) => {
  const element = document.createElement("div");
  document.body.append(element);
  islands.push(island(component, props, element));
  return element;
};
afterEach(() => {
  for (const each of islands.splice(0)) each.dispose();
  document.body.innerHTML = "";
});

const plugin = {
  after: (ms: number, run: () => void) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  listen: (target: EventTarget, type: string, listener: (event: Event) => void, options?: AddEventListenerOptions) => {
    target.addEventListener(type, listener, options);
    return () => target.removeEventListener(type, listener, options);
  },
} as never;

const session: SessionInfo = { id: "a", cwd: "/repo", createdAt: 0, updatedAt: 0, lastSeq: 1, title: "Fix the flaky test" };

const rowProps = (extra: Partial<SidebarRowProps> = {}): SidebarRowProps => ({
  session,
  active: false,
  running: false,
  unread: false,
  drafted: false,
  now: 60_000 * 5,
  href: "/t/a",
  select: () => {},
  rename: () => {},
  actions: [],
  project: "lemma",
  branch: "main",
  worktree: false,
  ...extra,
});

describe("a thread's row", () => {
  test("shows its title, project, branch, and age, and opens on a plain click", async () => {
    const select = vi.fn();
    const ThreadRow = makeThreadRow(plugin);
    const element = mount(ThreadRow, rowProps({ select }));
    await vi.waitFor(() => expect(element.querySelector(".thread-title")?.textContent).toBe("Fix the flaky test"));
    expect(element.querySelector(".thread-project")?.textContent).toBe("lemma");
    expect(element.querySelector(".thread-branch")?.textContent).toBe("main");
    expect(element.querySelector(".thread-when")?.textContent).toBe("5m");
    const link = element.querySelector<HTMLAnchorElement>("a.thread-open")!;
    expect(link.getAttribute("href")).toBe("/t/a");
    expect(link.hasAttribute("data-session-row")).toBe(true);
    const plain = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(select).toHaveBeenCalledTimes(1);
    // With a modifier, the browser opens the link elsewhere.
    const elsewhere = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, metaKey: true });
    link.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(false);
    expect(select).toHaveBeenCalledTimes(1);
  });

  test("renames on a double-click, keeping what is typed as it draws again, and saves on Enter", async () => {
    const rename = vi.fn();
    const now = state(60_000);
    const ThreadRow = makeThreadRow(plugin);
    // The clock ticking draws the row again while its title is edited.
    let draws = 0;
    const Ticking = view("Ticking", (h) => {
      draws++;
      return ThreadRow(h, { props: rowProps({ rename, now: get(now) }) });
    });
    const element = mount(Ticking);
    await vi.waitFor(() => expect(element.querySelector("a.thread-open")).not.toBeNull());
    element.querySelector("a.thread-open")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector<HTMLInputElement>("input.thread-rename")?.value).toBe("Fix the flaky test"));
    const input = element.querySelector<HTMLInputElement>("input.thread-rename")!;
    input.value = "Fix the test";
    const before = draws;
    set(now, 120_000);
    await vi.waitFor(() => expect(draws).toBeGreaterThan(before));
    expect(element.querySelector("input.thread-rename")).toBe(input);
    expect(input.value).toBe("Fix the test");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(rename).toHaveBeenCalledWith("Fix the test");
    await vi.waitFor(() => expect(element.querySelector("a.thread-open")).not.toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(element.querySelector("a.thread-open")));
  });

  test("an archived one is a slim row that offers to unarchive it", async () => {
    const archive = vi.fn();
    const ThreadRow = makeThreadRow(plugin);
    const element = mount(ThreadRow, rowProps({ session: { ...session, archived: true }, archive }));
    await vi.waitFor(() => expect(element.querySelector(".thread-row.slim")).not.toBeNull());
    const button = element.querySelector<HTMLButtonElement>(".thread-archive")!;
    expect(button.getAttribute("aria-label")).toBe("Unarchive Fix the flaky test");
    expect(button.textContent).toContain("Unarchive");
    button.click();
    expect(archive).toHaveBeenCalledTimes(1);
  });
});
