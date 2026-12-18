// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDialogs } from "@lemma/frame";
import { DialogPart } from "@lemma/look";
import type { DialogProps } from "@lemma/look";
import type { SessionInfo } from "@lemma/sessions";
import type { ThreadsService } from "@lemma/threads";
import { get, island, providePageSlots, root, set, state, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService, WebPluginContext } from "@lemma/web";
import { DELETE_DIALOG, makeDeleteThread } from "../src/delete.ts";

/** A dialog drawn in place: its title and its buttons. */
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

const thread = (id: string): SessionInfo => ({ id, cwd: "/work", createdAt: 0, updatedAt: 0, lastSeq: 1, title: `Thread ${id}` });

/** The dialog over threads `t1` and `t2`, `t1` open, drawn into the page. */
const draw = () => {
  providePageSlots(slots());
  const list = state<readonly SessionInfo[]>([thread("t1"), thread("t2")]);
  const removed: string[] = [];
  const threads = {
    list: () => get(list),
    activeId: () => "t1",
    active: () => get(list).find((session) => session.id === "t1"),
    running: () => [],
    remove: async (id: string) => {
      removed.push(id);
      set(list, (all) => all.filter((session) => session.id !== id));
    },
  } as unknown as ThreadsService;
  const plugin = { action: (_name: string, run: () => unknown) => () => void run() } as unknown as WebPluginContext<unknown>;
  const { dialogs, deleting } = root((dispose) => {
    ends.push(dispose);
    const dialogs = createDialogs();
    return { dialogs, deleting: makeDeleteThread({ plugin, threads, dialogs }) };
  });
  const element = document.createElement("div");
  document.body.append(element);
  drawn.push(island(deleting.Layer, {}, element));
  return { element, dialogs, deleting, list, removed };
};

describe("the Delete thread dialog", () => {
  it("closes when the thread it asks about is deleted elsewhere, so the keys are not held back with nothing shown", async () => {
    const { element, dialogs, deleting, list } = draw();
    deleting.ask();
    await vi.waitFor(() => expect(element.querySelector("h2")?.textContent).toBe("Delete “Thread t1”?"));
    expect(dialogs.current()).toBe(DELETE_DIALOG);
    set(list, [thread("t2")]);
    expect(dialogs.current()).toBeUndefined();
    await vi.waitFor(() => expect(element.querySelector(".dialog")).toBeNull());
  });

  it("deletes the thread it was opened about, and closes", async () => {
    const { element, dialogs, deleting, removed } = draw();
    const button = (label: string) => [...element.querySelectorAll<HTMLButtonElement>("button")].find((each) => each.textContent === label);
    deleting.ask();
    await vi.waitFor(() => expect(button("Delete thread")).toBeDefined());
    button("Delete thread")!.click();
    expect(removed).toEqual(["t1"]);
    expect(dialogs.current()).toBeUndefined();
    await vi.waitFor(() => expect(element.querySelector(".dialog")).toBeNull());
  });
});
