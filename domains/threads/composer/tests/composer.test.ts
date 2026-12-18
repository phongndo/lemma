// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { ComposerCompletions, ComposerRegion, ComposerTakeovers, ThreadHolds, written } from "@lemma/threads";
import type { ComposerTakeover, ThreadDraft } from "@lemma/threads";
import { First, afterDraw, extendWebPlugin, get, island, pageState, providePageSlots, root, set, signal, state, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService, WebPluginContext, WebPluginDefinition } from "@lemma/web";
import { ThreadRoute } from "@lemma/sessions";
import composer from "../src/index.ts";

/** Slots over plain atoms, which the plugin adds to and the page draws from. */
const fakeSlots = () => {
  const atoms = new Map<string, ReturnType<typeof state<readonly SlotItem<any>[]>>>();
  const atomOf = (slot: Slot<any>) => {
    let found = atoms.get(slot.name);
    if (found === undefined) atoms.set(slot.name, (found = pageState<readonly SlotItem<any>[]>([])));
    return found;
  };
  return {
    list: (slot: Slot<any>) => get(atomOf(slot)),
    first: (slot: Slot<any>) => get(atomOf(slot))[0],
    add: (slot: Slot<any>, item: SlotItem<any>) => {
      set(atomOf(slot), (all) => [...all, item]);
      return () => set(atomOf(slot), (all) => all.filter((each) => each !== item));
    },
    fail: (_slot: Slot<any>, _item: SlotItem<any>, error: unknown) => {
      throw error;
    },
  } as unknown as SlotsService;
};

let definition: WebPluginDefinition<any, any, any> | undefined;
extendWebPlugin(composer, (found) => (definition = found));

const shown: Island<{}>[] = [];
const ends: (() => void)[] = [];
afterEach(() => {
  for (const each of shown.splice(0)) each.dispose();
  for (const end of ends.splice(0)) end();
  providePageSlots(undefined);
  document.body.innerHTML = "";
});

/** A promise the test settles. */
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

/** A prompt the composer sent (`Threads.send`): what with, and what answers it (taken, or refused). */
interface Sent {
  readonly text: string;
  readonly options: Record<string, unknown> & { readonly onThread?: (sessionId: string) => void };
  readonly answer: (accepted: boolean) => void;
}

/**
 * The composer over plain signals. `manual`: each send waits for the test to answer it (`calls`), else it is taken at
 * once. `blank`: which threads are blank (none shown is). `dirs`: each new chat's directory asked for
 * (`Workspace.newChatDir`), which the test answers, when `manualDirs`. `addressed`: the thread the address names;
 * `loaded`: whether the list of threads has loaded.
 */
const start = (
  options: {
    readonly manual?: boolean;
    readonly manualDirs?: boolean;
    readonly blank?: (id: string) => boolean;
    readonly addressed?: string;
    readonly loaded?: boolean;
  } = {},
) => {
  const slots = fakeSlots();
  providePageSlots(slots);
  const [activeId, setActiveId] = signal<string | undefined>(undefined);
  const [drafts, setDrafts] = signal<ReadonlyMap<string, ThreadDraft>>(new Map());
  const sent: string[] = [];
  const calls: Sent[] = [];
  const dirs: { readonly text: string; readonly resolve: (dir: string | undefined) => void }[] = [];
  const modes: (string | undefined)[] = [];
  const [busy, setBusy] = signal(false);
  const [loaded, setLoaded] = signal(options.loaded ?? true);
  const threads = {
    loaded,
    activeId,
    blank: () => {
      const id = activeId();
      return id === undefined || (options.blank?.(id) ?? false);
    },
    busy,
    branch: () => [],
    queue: () => [],
    answer: () => undefined,
    drafts,
    draft: (key: string) => drafts().get(key),
    // As `Threads` keeps them: one with nothing written is none.
    setDraft: (key: string, draft: ThreadDraft | undefined) =>
      setDrafts((all) => {
        const next = new Map(all);
        if (!written(draft)) next.delete(key);
        else next.set(key, draft!);
        return next;
      }),
    send: async (content: readonly { readonly type: string; readonly text?: string }[], sendOptions: Sent["options"] & { readonly whenBusy?: string }) => {
      const text = content.map((part) => part.text ?? "").join("");
      sent.push(text);
      modes.push(sendOptions.whenBusy);
      if (options.manual !== true) return true;
      const answer = deferred<boolean>();
      calls.push({ text, options: sendOptions, answer: answer.resolve });
      return answer.promise;
    },
  };
  const services = {
    client: { connected: () => true },
    threads,
    models: { selected: () => undefined, turnOptions: () => ({}) },
    workspace: {
      newChatDir: async (text: string) => {
        if (options.manualDirs !== true) return undefined;
        const dir = deferred<string | undefined>();
        dirs.push({ text, resolve: dir.resolve });
        return dir.promise;
      },
    },
    notify: { toast: () => {}, report: () => {} },
    router: {
      block: () => () => {},
      matchOf: (route: unknown) => (route === ThreadRoute && options.addressed !== undefined ? { params: { id: options.addressed }, search: {} } : undefined),
    },
    webPlugins: { list: () => [] },
    slots,
  };
  const plugin = {
    id: "threads.composer",
    config: { send: "enter", whenBusy: "steer", stop: "escape-twice" },
    action:
      (_name: string, run: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) =>
        void run(...args),
    after: (ms: number, run: () => void) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    listen: (target: EventTarget, type: string, listener: (event: Event) => void) => {
      target.addEventListener(type, listener);
      return () => target.removeEventListener(type, listener);
    },
    onCleanup: () => {},
  } as unknown as WebPluginContext<unknown>;
  root((dispose) => {
    ends.push(dispose);
    definition!.setup(services, plugin);
  });
  slots.add(ComposerCompletions, {
    id: "files",
    trigger: "@",
    label: "Files",
    suggest: (query: string) => ["a", "b"].map((name) => ({ key: name, label: `${query}${name}`, insert: `@${query}${name}` })),
  });
  const Page = view("Page", (h) => h.div(First(h, { slot: ComposerRegion })));
  const element = document.createElement("div");
  document.body.append(element);
  let page = island(Page, {}, element);
  shown.push(page);
  /** The composer leaves the page (settings show over it) and comes back: a new instance of it. */
  const remount = async () => {
    page.dispose();
    await vi.waitFor(() => expect(box(element)).toBeNull());
    page = island(Page, {}, element);
    shown.push(page);
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    return box(element)!;
  };
  return { element, slots, sent, calls, dirs, modes, drafts, setActiveId, setBusy, setLoaded, remount };
};

/** Whether anything holds `sessionId` (`ThreadHolds`), as the blank-thread deleter asks. */
const held = (slots: SlotsService, sessionId: string) => slots.list(ThreadHolds).some((hold) => hold.holds(sessionId));

/** A drag of files over `target`, or leaving it for `to`, as the page fires them. */
const drag = (target: EventTarget, type: "dragover" | "dragleave" | "drop", to?: EventTarget | null) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [] } });
  Object.defineProperty(event, "relatedTarget", { value: to ?? null });
  target.dispatchEvent(event);
  return event;
};

const box = (element: Element) => element.querySelector<HTMLTextAreaElement>("form.composer textarea");

/** Types `text` into the box as the person would: the field's value, its cursor at the end, then its `input`. */
const type = (field: HTMLTextAreaElement, text: string) => {
  field.value = text;
  field.setSelectionRange(text.length, text.length);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

const key = (field: HTMLTextAreaElement, name: string) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  field.dispatchEvent(event);
  return event;
};

describe("the composer", () => {
  test("holds a prompt written on a thread's page until the list shows that thread, keeping it in its draft", async () => {
    // A reload of the page of thread t1: the address names it before the list says it is there.
    const { element, sent, drafts, setActiveId, setLoaded } = start({ addressed: "t1", loaded: false });
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)!;
    field.focus();
    type(field, "hello");
    await vi.waitFor(() => expect(drafts().get("t1")?.text).toBe("hello"));
    key(field, "Enter");
    expect(element.querySelector<HTMLButtonElement>("form.composer button.send")?.disabled).toBe(true);
    await new Promise<void>((resolve) => afterDraw(resolve));
    expect(sent).toEqual([]);
    expect(field.value).toBe("hello");
    // The list shows the thread: the box holds the same prompt, and sends it there.
    setLoaded(true);
    setActiveId("t1");
    await new Promise<void>((resolve) => afterDraw(resolve));
    expect(field.value).toBe("hello");
    key(field, "Enter");
    await vi.waitFor(() => expect(sent).toEqual(["hello"]));
  });

  test("keeps one text box while its menus, a takeover's banner, and the thread change", async () => {
    const { element, slots, setActiveId } = start();
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)! as HTMLTextAreaElement & { mark?: boolean };
    field.mark = true;
    field.focus();
    type(field, "@x");
    await vi.waitFor(() => expect(element.querySelectorAll('[role="option"]')).toHaveLength(2));
    expect(field.getAttribute("aria-controls")).toBe(element.querySelector('[role="listbox"]')?.id);
    const takeover = {
      id: "ask",
      sessionId: () => "t1",
      key: () => "q1",
      banner: view("Banner", (h) => h.p.class("banner").children("A question")),
      waiting: view("Waiting", (h) => h.p.class("waiting").children("Waiting")),
      text: () => "",
      setText: () => {},
      placeholder: () => "Answer",
      submit: () => {},
      submitLabel: () => "Submit answers",
    } satisfies SlotItem<ComposerTakeover>;
    slots.add(ComposerTakeovers, takeover);
    setActiveId("t1");
    await vi.waitFor(() => expect(element.querySelector(".waiting, .banner")).not.toBeNull());
    expect(box(element)).toBe(field);
    expect(field.mark).toBe(true);
  });

  test("leaves the box's text to the composer, so the page never puts back what it last drew over keys typed since", async () => {
    const { element } = start();
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)!;
    field.focus();
    // Text the composer has yet to hear, as keys typed before the page draws: the page puts back the field's value a
    // frame after a `change` when it controls it.
    field.value = "typed";
    field.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise<void>((resolve) => afterDraw(resolve));
    expect(field.value).toBe("typed");
  });

  test("fits the box to a key typed once, not again as the text it typed comes back", async () => {
    const { element, setActiveId } = start();
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)!;
    field.focus();
    await new Promise<void>((resolve) => afterDraw(resolve));
    // Each fit sets the box's height twice (to `auto`, to measure, then to its text's): a forced layout each time.
    let fits = 0;
    const heights = new MutationObserver((records) => (fits += records.filter((record) => record.oldValue?.includes("auto") === false).length));
    heights.observe(field, { attributes: true, attributeFilter: ["style"], attributeOldValue: true });
    type(field, "a");
    await new Promise<void>((resolve) => afterDraw(resolve));
    expect(fits).toBe(1);
    // Text the box did not type is fitted to: another thread's draft.
    fits = 0;
    setActiveId("t2");
    await new Promise<void>((resolve) => afterDraw(resolve));
    expect(field.value).toBe("");
    expect(fits).toBe(1);
    heights.disconnect();
  });

  test("picks a suggestion with Enter, its cursor after it, and sends with the next Enter", async () => {
    const { element, sent } = start();
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)!;
    field.focus();
    type(field, "see @x");
    await vi.waitFor(() => expect(element.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe("xa"));
    expect(key(field, "ArrowDown").defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(element.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe("xb"));
    expect(key(field, "Enter").defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(field.value).toBe("see @xb "));
    expect(field.selectionStart).toBe("see @xb ".length);
    await vi.waitFor(() => expect(element.querySelector(".completions")).toBeNull());
    key(field, "Enter");
    await vi.waitFor(() => expect(sent).toEqual(["see @xb "]));
    await vi.waitFor(() => expect(field.value).toBe(""));
  });

  test("sends once from the form's submit, which the page does not follow, and steers once from its button", async () => {
    const errors = vi.spyOn(console, "error");
    const { element, sent, modes, setBusy } = start();
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)!;
    type(field, "first");
    const submit = new Event("submit", { bubbles: true, cancelable: true });
    element.querySelector("form.composer")!.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(sent).toEqual(["first"]));
    setBusy(true);
    type(field, "second");
    await vi.waitFor(() => expect(element.querySelector<HTMLButtonElement>('.send[aria-label="Steer"]')?.disabled).toBe(false));
    // Its own click sends, and cancels the form's submit, which would send again.
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    element.querySelector<HTMLButtonElement>('.send[aria-label="Steer"]')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(sent).toEqual(["first", "second"]));
    expect(modes).toEqual(["steer", "steer"]);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("sending", () => {
  test("a blank thread's first prompt goes to the thread it was written in, however long its worktree takes", async () => {
    const { element, slots, dirs, calls, setActiveId } = start({ manual: true, manualDirs: true, blank: (id) => id === "A" });
    setActiveId("A");
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)!;
    type(field, "start here");
    key(field, "Enter");
    await vi.waitFor(() => expect(dirs.map((dir) => dir.text)).toEqual(["start here"]));
    // Kept while its worktree is made, so leaving it does not delete it.
    expect(held(slots, "A")).toBe(true);
    setActiveId("B");
    dirs[0]!.resolve("/work/start-here");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.options).toMatchObject({ to: "A", cwd: "/work/start-here" });
    expect(held(slots, "A")).toBe(true);
    calls[0]!.answer(true);
    await vi.waitFor(() => expect(held(slots, "A")).toBe(false));
  });

  test("a prompt refused after the composer was drawn again returns to its thread, ahead of what was typed since", async () => {
    const { element, calls, drafts, setActiveId, remount } = start({ manual: true });
    setActiveId("t1");
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    type(box(element)!, "sent");
    key(box(element)!, "Enter");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const field = await remount();
    type(field, "x");
    calls[0]!.answer(false);
    await vi.waitFor(() => expect(field.value).toBe("sent\n\nx"));
    type(field, "sent\n\nxy");
    expect(drafts().get("t1")?.text).toBe("sent\n\nxy");
  });

  test("a new thread's prompt, refused after another thread was opened, returns to the new-thread page, not to that thread", async () => {
    const { element, calls, drafts, setActiveId } = start({ manual: true });
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)!;
    type(field, "start");
    key(field, "Enter");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.options).toMatchObject({ to: "" });
    setActiveId("C");
    type(field, "mine");
    calls[0]!.answer(false);
    await vi.waitFor(() => expect(drafts().get("")?.text).toBe("start"));
    expect(drafts().get("C")?.text).toBe("mine");
    expect(field.value).toBe("mine");
  });

  test("a new thread's prompt, refused, returns to the thread made for it", async () => {
    const { element, calls, drafts, setActiveId } = start({ manual: true });
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)!;
    type(field, "start");
    key(field, "Enter");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    calls[0]!.options.onThread?.("N");
    setActiveId("N");
    calls[0]!.answer(false);
    await vi.waitFor(() => expect(field.value).toBe("start"));
    expect(drafts().get("N")).toMatchObject({ text: "start" });
    expect(drafts().has("")).toBe(false);
  });

  test("a send going out in one thread leaves another's send, Enter, and takeover alone", async () => {
    const { element, slots, calls, setActiveId } = start({ manual: true });
    setActiveId("A");
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const field = box(element)!;
    type(field, "in A");
    key(field, "Enter");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    slots.add(ComposerTakeovers, {
      id: "ask",
      sessionId: () => "B",
      key: () => "q1",
      banner: view("Banner", (h) => h.p.class("banner").children("A question")),
      waiting: view("Waiting", (h) => h.p.class("waiting").children("Waiting")),
      text: () => "",
      setText: () => {},
      placeholder: () => "Answer",
      submit: () => {},
      submitLabel: () => "Submit answers",
    } satisfies SlotItem<ComposerTakeover>);
    setActiveId("B");
    // B's own question takes its box: A's prompt going out is not B's.
    await vi.waitFor(() => expect(element.querySelector(".banner")).not.toBeNull());
    key(field, "Escape");
    await vi.waitFor(() => expect(element.querySelector(".banner")).toBeNull());
    type(field, "in B");
    await vi.waitFor(() => expect(element.querySelector<HTMLButtonElement>('.send[aria-label="Send"]')?.disabled).toBe(false));
    key(field, "Enter");
    await vi.waitFor(() =>
      expect(calls.map((call) => [call.text, call.options.to])).toEqual([
        ["in A", "A"],
        ["in B", "B"],
      ]),
    );
  });

  test("the drag highlight goes once a drag leaves the form, from wherever in it, or drops elsewhere", async () => {
    const { element } = start();
    await vi.waitFor(() => expect(box(element)).not.toBeNull());
    const form = element.querySelector("form.composer")!;
    const field = box(element)!;
    drag(field, "dragover");
    await vi.waitFor(() => expect(form.classList.contains("dragging")).toBe(true));
    // Into the box from the form: still over it.
    drag(form, "dragleave", field);
    await new Promise<void>((resolve) => afterDraw(resolve));
    expect(form.classList.contains("dragging")).toBe(true);
    // Out of the page straight from the box.
    drag(field, "dragleave", null);
    await vi.waitFor(() => expect(form.classList.contains("dragging")).toBe(false));
    drag(field, "dragover");
    await vi.waitFor(() => expect(form.classList.contains("dragging")).toBe(true));
    // To the page beside it.
    drag(field, "dragleave", document.body);
    await vi.waitFor(() => expect(form.classList.contains("dragging")).toBe(false));
    drag(field, "dragover");
    await vi.waitFor(() => expect(form.classList.contains("dragging")).toBe(true));
    // Dropped elsewhere with no leave heard (Escape, or a leave the browser did not tell).
    drag(document.body, "drop");
    await vi.waitFor(() => expect(form.classList.contains("dragging")).toBe(false));
  });
});
