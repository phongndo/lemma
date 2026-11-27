// @vitest-environment happy-dom
import { BrowserHost } from "@effect/ui/html";
import { DialogPart } from "@lemma/look";
import type { DialogProps } from "@lemma/look";
import type { SessionInfo } from "@lemma/sessions";
import { get, providePageSlots, set, state, view } from "@lemma/web";
import type { Content, Slot, SlotItem, SlotsService } from "@lemma/web";
import { Effect, Fiber, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeleteThreadsDialog } from "../src/delete.ts";
import type { DeleteThreadsDialogProps } from "../src/delete.ts";
import type { ThreadsService } from "../src/threads.ts";

/** Waits until `check` passes: a change is drawn once it has been taken in, not at once. */
const until = (check: () => void) => vi.waitFor(check);
const running: Fiber.Fiber<unknown, unknown>[] = [];
const mount = (component: unknown) => {
  const element = document.createElement("div");
  document.body.append(element);
  running.push(Layer.launch(BrowserHost.mount(component as never, {} as never, element) as Layer.Layer<never>).pipe(Effect.runFork));
  return element;
};
afterEach(async () => {
  for (const fiber of running.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
  document.body.innerHTML = "";
  providePageSlots(undefined);
});

/** Slots that hold a plain dialog: its title, its children, then its footer. */
const withDialog = () => {
  const PlainDialog = view<DialogProps>("PlainDialog", (h, props) =>
    h.div.class("dialog", props.class).children(h.h2(props.title as Content), h.div.class("body").children(props.children), h.footer(props.footer as Content)),
  );
  const items: readonly SlotItem<any>[] = [{ id: "plain", component: PlainDialog }];
  const first = (slot: Slot<any>) => (slot.name === DialogPart.name ? items[0] : undefined);
  providePageSlots({ list: (slot: Slot<any>) => (first(slot) === undefined ? [] : items), first, fail: () => undefined } as unknown as SlotsService);
};

const session = (id: string, title: string): SessionInfo => ({ id, title }) as unknown as SessionInfo;

const draw = (props: Omit<DeleteThreadsDialogProps, "plugin" | "threads"> & { readonly running?: readonly string[] }) => {
  const removed: string[] = [];
  const runningIds = state<readonly string[]>(props.running ?? []);
  const threads = { running: () => get(runningIds), remove: async (id: string) => void removed.push(id) } as unknown as ThreadsService;
  const plugin = {
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void fn(...args),
  };
  const Shown = view("Shown", (h) => DeleteThreadsDialog(h, { props: { ...props, plugin, threads } }));
  return { element: mount(Shown), removed, runningIds };
};

describe("DeleteThreadsDialog", () => {
  it("asks for one thread by its title, and deletes it", async () => {
    withDialog();
    let closed = 0;
    const { element, removed } = draw({ sessions: [session("a", "Fix the build")], close: () => void closed++ });
    await until(() => expect(element.querySelector("h2")?.textContent).toBe("Delete “Fix the build”?"));
    expect(element.querySelector(".dialog")?.classList.contains("delete-threads-dialog")).toBe(true);
    expect([...element.querySelectorAll(".body p")].map((p) => p.textContent)).toEqual([
      "This permanently deletes it, with everything said and done in it. It cannot be undone.",
      "A worktree Lemma made for it may go with it, unless it holds uncommitted work; its branch stays.",
    ]);
    const [cancel, remove] = element.querySelectorAll("footer button");
    expect(cancel?.hasAttribute("data-autofocus")).toBe(true);
    expect(remove?.textContent).toBe("Delete thread");
    (remove as HTMLButtonElement).click();
    await until(() => expect(closed).toBe(1));
    expect(removed).toEqual(["a"]);
  });

  it("keeps running threads, says so, and follows them", async () => {
    withDialog();
    const { element, removed, runningIds } = draw({
      sessions: [session("a", "A"), session("b", "B"), session("c", "C")],
      hidden: 2,
      running: ["b"],
      close: () => undefined,
    });
    await until(() => expect(element.querySelector("h2")?.textContent).toBe("Delete 3 threads?"));
    const lines = [...element.querySelectorAll(".body p")].map((p) => p.textContent);
    expect(lines[0]).toBe("2 of them are hidden by the search.");
    expect(lines.at(-1)).toBe("1 thread still running is kept; stop it to delete it.");
    expect(element.querySelector(".body p.tw\\:text-warn")).not.toBeNull();
    expect(element.querySelector("footer .button-danger")?.textContent).toBe("Delete 2 threads");
    set(runningIds, ["a", "b", "c"]);
    await until(() => expect(element.querySelector("footer .button-danger")?.textContent).toBe("Delete 0 threads"));
    expect(element.querySelector<HTMLButtonElement>("footer .button-danger")?.disabled).toBe(true);
    set(runningIds, []);
    await until(() => expect(element.querySelector("footer .button-danger")?.textContent).toBe("Delete 3 threads"));
    element.querySelector<HTMLButtonElement>("footer .button-danger")?.click();
    await until(() => expect(removed).toEqual(["a", "b", "c"]));
  });
});
