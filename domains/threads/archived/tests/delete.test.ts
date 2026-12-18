// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDialogs } from "@lemma/frame";
import { DialogPart } from "@lemma/look";
import type { DialogProps } from "@lemma/look";
import type { SessionInfo } from "@lemma/sessions";
import type { ThreadsService } from "@lemma/threads";
import { get, island, providePageSlots, root, set, state, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService, WebPluginContext } from "@lemma/web";
import { DELETE_DIALOG, makeDeleteThreads } from "../src/delete.ts";

/** A dialog drawn in place: its title, body, and buttons. */
const PlainDialog = view<DialogProps>("PlainDialog", (h, props) => h.div.class("dialog").children(h.h2(props.title), props.children, props.footer));
const slots = (): SlotsService => {
  const dialog: readonly SlotItem<any>[] = [{ id: "dialog", component: PlainDialog }];
  const items = (slot: Slot<any>): readonly SlotItem<any>[] => (slot === DialogPart ? dialog : []);
  return { list: items, first: (slot: Slot<any>) => items(slot)[0], fail: () => {} } as unknown as SlotsService;
};

const drawn: Island<{}>[] = [];
const ends: (() => void)[] = [];
afterEach(() => {
  for (const each of drawn.splice(0)) each.dispose();
  for (const end of ends.splice(0)) end();
  providePageSlots(undefined);
  document.body.innerHTML = "";
});

const archived = (id: string, more: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  cwd: "/work",
  createdAt: 0,
  updatedAt: 0,
  lastSeq: 1,
  title: `Thread ${id}`,
  archived: true,
  ...more,
});

describe("Settings › Archived's delete dialog", () => {
  it("drops threads unarchived or deleted elsewhere, and closes when none is left, rather than asking to delete none", async () => {
    providePageSlots(slots());
    const list = state<readonly SessionInfo[]>([archived("a"), archived("b"), archived("c")]);
    const threads = { list: () => get(list), running: () => [], remove: async () => {} } as unknown as ThreadsService;
    const plugin = { action: (_name: string, run: () => unknown) => () => void run() } as unknown as WebPluginContext<unknown>;
    const { dialogs, deleting } = root((dispose) => {
      ends.push(dispose);
      const dialogs = createDialogs();
      return { dialogs, deleting: makeDeleteThreads({ plugin, threads, dialogs, shown: () => get(list) }) };
    });
    const element = document.createElement("div");
    document.body.append(element);
    drawn.push(island(deleting.Layer, {}, element));
    const title = () => element.querySelector("h2")?.textContent;
    deleting.ask(["a", "b"]);
    await vi.waitFor(() => expect(title()).toBe("Delete 2 threads?"));
    // Unarchived elsewhere: no longer this page's to delete.
    set(list, [archived("a", { archived: false }), archived("b"), archived("c")]);
    await vi.waitFor(() => expect(title()).toBe("Delete “Thread b”?"));
    set(list, [archived("a", { archived: false }), archived("c")]);
    expect(dialogs.current()).toBeUndefined();
    await vi.waitFor(() => expect(element.querySelector(".dialog")).toBeNull());
    expect(dialogs.current()).not.toBe(DELETE_DIALOG);
  });
});
