// @vitest-environment happy-dom
import { WorkspaceChannels } from "@lemma/workspace";
import type { GitBranch, WorkspaceStatus } from "@lemma/workspace";
import { WorktreeActions } from "@lemma/workspace/web";
import { createDialogs, Layers } from "@lemma/frame";
import type { DialogsService } from "@lemma/frame";
import { ThreadCard } from "@lemma/threads";
import { DialogPart, MenuItemPart } from "@lemma/look";
import type { DialogProps, MenuItemProps } from "@lemma/look";
import { extendWebPlugin, get, island, providePageSlots, root, set, state, view } from "@lemma/web";
import type { Slot, SlotsService } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/index.ts";

// happy-dom has no popovers: the fallback menu's close is a no-op here, as the test sends its `toggle` itself.
Object.assign(HTMLElement.prototype, { hidePopover() {}, showPopover() {} });

const ends: (() => void)[] = [];
const mount = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  ends.push(island(component, {}, element).dispose);
  return element;
};
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

/** Menu items and dialogs drawn plainly: what the kit would draw. */
const PlainItem = view<MenuItemProps>("PlainItem", (h, props) =>
  h.button
    .class("item")
    .on("click", () => (props.close(), props.run(), undefined))
    .children(props.label),
);
const PlainDialog = view<DialogProps>("PlainDialog", (h, props) => h.div.class("dialog").children(props.children as never, props.footer as never));
const withParts = () => {
  const items: Record<string, { readonly id: string; readonly component: unknown }> = {
    [MenuItemPart.name]: { id: "item", component: PlainItem },
    [DialogPart.name]: { id: "dialog", component: PlainDialog },
  };
  providePageSlots({ list: () => [], first: (slot: Slot<any>) => items[slot.name], fail: () => undefined } as unknown as SlotsService);
};

/** A promise and what settles it, for a test to answer a call when it chooses. */
const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

const statusOf = (path: string, branch = "main"): WorkspaceStatus =>
  ({ path, exists: true, git: { root: path, branch, head: "abc", changes: 0, ahead: 0, behind: 0 } }) as unknown as WorkspaceStatus;
const branch = (name: string, current = false) => ({ name, current, remote: false }) as unknown as GitBranch;

/** Runs the plugin's setup over fakes; each channel call waits in `calls` for the test to answer it. */
const start = () => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any[]>();
  const dir = state<string | undefined>("/a");
  const status = state<WorkspaceStatus | undefined>(statusOf("/a"));
  // The frame's own dialogs, made under the plugin's owner below.
  let dialogs!: DialogsService;
  const statuses: WorkspaceStatus[] = [];
  const calls: { readonly channel: unknown; readonly args: any; readonly done: (value: unknown) => void; readonly fail: (error: unknown) => void }[] = [];
  const services = {
    client: {
      channel: {
        call: (channel: unknown, args: unknown) => {
          const answer = deferred<unknown>();
          calls.push({ channel, args, done: answer.resolve, fail: answer.reject });
          return answer.promise;
        },
      },
    },
    threads: { running: () => [], list: () => [], blank: () => false, active: () => undefined, newThread: async () => {} },
    workspace: {
      workingDir: () => get(dir),
      status: () => get(status),
      setStatus: (next: WorkspaceStatus) => statuses.push(next),
      isStandalone: () => false,
      place: () => undefined,
      projectName: (path: string) => path,
      project: () => get(dir),
      projects: () => [],
      newWorktree: () => false,
      worktree: () => ({ enabled: false }),
      fromRemote: () => false,
      refreshPlaces: async () => {},
      refresh: async () => {},
    },
    notify: { toast: () => 0, report: () => {} },
    slots: {
      add: (slot: Slot<any>, item: any) => (added.set(slot.name, [...(added.get(slot.name) ?? []), item]), () => {}),
      list: (slot: Slot<any>) => added.get(slot.name) ?? [],
    },
    get dialogs() {
      return dialogs;
    },
  };
  const context = {
    id: "workspace.bar",
    onCleanup: () => {},
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void fn(...args),
  };
  root((dispose) => {
    ends.push(dispose);
    dialogs = createDialogs();
    definition.setup(services, context);
  });
  const item = (slot: Slot<any>, id: string) => added.get(slot.name)!.find((each) => each.id === id);
  return { item, calls, dir, status, statuses, dialogs };
};

/** Opens the fallback popover in `element`, as the browser does: its `toggle` event says it is open. */
const open = (element: HTMLElement) =>
  element.querySelector("[popover]")!.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open", oldState: "closed" }));
const close = (element: HTMLElement) =>
  element.querySelector("[popover]")!.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed", oldState: "open" }));
const labels = (element: HTMLElement) => [...element.querySelectorAll(".item")].map((item) => item.textContent);

describe("the branch menu", () => {
  it("lists only the branches of the folder it is for, and applies a switch's status only to that folder", async () => {
    withParts();
    const { item, calls, dir, status, statuses } = start();
    const element = mount(item(ThreadCard, "workspace.branch").component);
    await vi.waitFor(() => expect(element.querySelector("[popover]")).not.toBeNull());
    open(element);
    await vi.waitFor(() => expect(calls.map((call) => [call.channel, call.args])).toEqual([[WorkspaceChannels.branches, { path: "/a" }]]));
    calls[0]!.done([branch("main", true), branch("feature-a")]);
    await vi.waitFor(() => expect(labels(element)).toEqual(["main", "feature-a"]));
    close(element);
    // Another thread, in another repository: its branches are asked for, and the first one's are not shown meanwhile.
    set(dir, "/b");
    set(status, statusOf("/b"));
    open(element);
    await vi.waitFor(() => expect(calls[1]?.args).toEqual({ path: "/b" }));
    await vi.waitFor(() => expect(element.querySelector(".picker-empty")).not.toBeNull());
    expect(labels(element)).not.toContain("feature-a");
    calls[1]!.done([branch("main", true), branch("feature-b")]);
    await vi.waitFor(() => expect(labels(element)).toEqual(["main", "feature-b"]));
    // Switching there, then moving on before it is done: its status is /b's, not the folder shown then.
    (element.querySelectorAll(".item")[1] as HTMLButtonElement).click();
    await vi.waitFor(() => expect(calls[2]?.channel).toBe(WorkspaceChannels.checkout));
    expect(calls[2]!.args).toEqual({ path: "/b", branch: "feature-b" });
    set(dir, "/c");
    set(status, statusOf("/c"));
    calls[2]!.done(statusOf("/b", "feature-b"));
    await settled();
    expect(statuses).toEqual([]);
  });
});

describe("removing a worktree", () => {
  it("can still remove it when asking about its changes failed, and can ask again", async () => {
    withParts();
    const { item, calls } = start();
    const layer = mount(item(Layers, "workspace-bar.remove-worktree").component);
    item(WorktreeActions, "workspace-bar.remove").run("/a/tree");
    await vi.waitFor(() => expect(calls.map((call) => [call.channel, call.args])).toEqual([[WorkspaceChannels.status, { path: "/a/tree" }]]));
    const remove = () => [...layer.querySelectorAll("button")].find((button) => button.textContent === "Remove worktree") as HTMLButtonElement;
    await vi.waitFor(() => expect(remove()).toBeDefined());
    expect(remove().disabled).toBe(true);
    calls[0]!.fail(new Error("host gone"));
    // Git refuses to remove a worktree with changes unless forced, so a plain removal is safe without knowing them.
    await vi.waitFor(() => expect(remove().disabled).toBe(false));
    expect(layer.textContent).toContain("host gone");
    const again = [...layer.querySelectorAll("button")].find((button) => button.textContent === "Check again") as HTMLButtonElement;
    again.click();
    await vi.waitFor(() => expect(calls[1]?.args).toEqual({ path: "/a/tree" }));
    expect(remove().disabled).toBe(true);
  });
});

describe("a removal that ends after its dialog was closed", () => {
  it("leaves the dialog opened since, another worktree's, alone", async () => {
    withParts();
    const { item, calls, dialogs } = start();
    const layer = mount(item(Layers, "workspace-bar.remove-worktree").component);
    // Remove A: its status is asked, then the removal starts and waits.
    item(WorktreeActions, "workspace-bar.remove").run("/a/one");
    await vi.waitFor(() => expect(calls.length).toBe(1));
    calls[0]!.done(statusOf("/a/one"));
    const button = (text: string) => [...layer.querySelectorAll("button")].find((each) => each.textContent === text) as HTMLButtonElement | undefined;
    await vi.waitFor(() => expect(button("Remove worktree")?.disabled).toBe(false));
    button("Remove worktree")!.click();
    await vi.waitFor(() => expect(calls[1]?.channel).toBe(WorkspaceChannels.removeWorktree));
    // The person closes A's dialog while it removes, and asks to remove B.
    button("Cancel")!.click();
    await settled();
    item(WorktreeActions, "workspace-bar.remove").run("/a/two");
    await vi.waitFor(() => expect(calls[2]?.args).toEqual({ path: "/a/two" }));
    calls[2]!.done(statusOf("/a/two"));
    await vi.waitFor(() => expect(layer.textContent).toContain("/a/two"));
    // A's removal ends: B's dialog stays.
    calls[1]!.done(undefined);
    await settled();
    expect(dialogs.current()).toBe("workspace-bar.remove-worktree");
    expect(layer.textContent).toContain("/a/two");
  });

  it("shows only the latest check of its changes", async () => {
    withParts();
    const { item, calls } = start();
    const layer = mount(item(Layers, "workspace-bar.remove-worktree").component);
    item(WorktreeActions, "workspace-bar.remove").run("/a/tree");
    await vi.waitFor(() => expect(calls.length).toBe(1));
    calls[0]!.fail(new Error("host gone"));
    const button = (text: string) => [...layer.querySelectorAll("button")].find((each) => each.textContent === text) as HTMLButtonElement | undefined;
    await vi.waitFor(() => expect(button("Check again")).toBeDefined());
    button("Check again")!.click();
    await vi.waitFor(() => expect(calls.length).toBe(2));
    calls[1]!.done({ ...statusOf("/a/tree"), git: { ...statusOf("/a/tree").git!, changes: 2 } });
    await vi.waitFor(() => expect(button("Remove, losing the changes")).toBeDefined());
    expect(layer.textContent).not.toContain("host gone");
  });
});
