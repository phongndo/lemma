// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { MarkdownPart } from "@lemma/look";
import type { MarkdownProps } from "@lemma/look";
import { ToolViews, Views, emptyLive } from "@lemma/threads";
import { Actions } from "@lemma/actions";
import type { LiveState, StepDraft } from "@lemma/threads";
import { assistant, branch, user } from "@lemma/threads/testing";
import type { EventData, SessionEvent } from "@lemma/sessions";
import { Contained, extendWebPlugin, get, island, pageState, providePageSlots, ref, root, set, signal, state, view } from "@lemma/web";
import type { Island, Slot, SlotItem, SlotsService, WebPluginContext, WebPluginDefinition } from "@lemma/web";
import transcript from "../src/index.ts";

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
    get: (slot: Slot<any>, id: string) => get(atomOf(slot)).find((item) => item.id === id),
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
extendWebPlugin(transcript, (found) => (definition = found));

const shown: Island<{}>[] = [];
const ends: (() => void)[] = [];
afterEach(() => {
  for (const each of shown.splice(0)) each.dispose();
  for (const end of ends.splice(0)) end();
  providePageSlots(undefined);
  document.body.innerHTML = "";
});

/** How often the markdown part drew each text: what a streaming delta draws again. */
const markdownDraws = new Map<string, number>();
const PlainMarkdown = view<MarkdownProps>("PlainMarkdown", (h, props) => {
  markdownDraws.set(props.text, (markdownDraws.get(props.text) ?? 0) + 1);
  return h.div.class("md", props.class).children(props.text);
});

const start = (events: readonly EventData[]) => {
  const slots = fakeSlots();
  providePageSlots(slots);
  slots.add(MarkdownPart, { id: "markdown", component: PlainMarkdown });
  const [log, setLog] = signal<readonly SessionEvent[]>(branch(...events));
  const [live, setLive] = signal<LiveState>(emptyLive);
  const [busy, setBusy] = signal(false);
  const threads = {
    activeId: () => "s1",
    active: () => undefined,
    busy,
    branch: log,
    live,
    log: () => ({ loaded: true }),
    queue: () => [],
    href: (id: string) => `/t/${id}`,
    withdraw: () => {},
  };
  const services = {
    client: { info: () => undefined },
    threads,
    router: { location: () => ({ hash: "" }), entry: () => ({ get: () => undefined, set: () => {} }) },
    slots,
    webPlugins: { list: () => [] },
    notify: { toast: () => {}, report: () => {} },
  };
  const plugin = {
    id: "threads.transcript",
    config: { expandTools: false, foldWork: true, promptRail: true },
    action:
      (_name: string, run: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) =>
        void run(...args),
    after: (ms: number, run: () => void) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    onCleanup: () => {},
  } as unknown as WebPluginContext<unknown>;
  root((dispose) => {
    ends.push(dispose);
    definition!.setup(services, plugin);
  });
  const Page = view("Page", (h) => {
    const item = slots.list(Views)[0]!;
    return h.div(Contained(h, { slot: Views, item, component: item.component }));
  });
  const element = document.createElement("div");
  document.body.append(element);
  shown.push(island(Page, {}, element));
  return { element, slots, setLog, setLive, setBusy };
};

const draft = (text: string): StepDraft => ({ turnId: "t2", stepId: "d1", blocks: [{ kind: "text", text }], finished: false, seq: 1 });

describe("the chat", () => {
  test("draws each turn's prompt and answer, its footer, and the rail's ticks", async () => {
    const { element } = start([
      { type: "turn-start", turnId: "t1" },
      user("first", "t1"),
      { type: "message", turnId: "t1", stepId: "s1", message: assistant([{ type: "text", text: "Hello there" }]) },
      { type: "turn-end", turnId: "t1", reason: "done" },
      { type: "turn-start", turnId: "t2" },
      user("second", "t2"),
      { type: "message", turnId: "t2", stepId: "s2", message: assistant([{ type: "text", text: "Again" }]) },
      { type: "turn-end", turnId: "t2", reason: "done" },
    ] as EventData[]);
    await vi.waitFor(() => expect(element.querySelectorAll(".transcript > section.turn")).toHaveLength(2));
    const [first] = element.querySelectorAll(".transcript > section.turn");
    expect(first?.getAttribute("data-turn")).toBe("t1");
    expect(first?.querySelector(".prompt")?.getAttribute("data-prompt")).toBe("e2");
    expect(first?.querySelector(".user-text")?.textContent).toBe("first");
    expect(first?.querySelector(".assistant > .md")?.textContent).toBe("Hello there");
    expect(first?.querySelector("footer.turn-footer .turn-usage")).not.toBeNull();
    await vi.waitFor(() => expect(element.querySelectorAll(".prompt-rail .prompt-tick")).toHaveLength(2));
  });

  test("a streaming step draws again alone, and its text lands as the logged answer", async () => {
    const opening = [
      { type: "turn-start", turnId: "t1" },
      user("first", "t1"),
      { type: "message", turnId: "t1", stepId: "s1", message: assistant([{ type: "text", text: "Logged answer" }]) },
      { type: "turn-end", turnId: "t1", reason: "done" },
      { type: "turn-start", turnId: "t2" },
      user("second", "t2"),
    ] as EventData[];
    const { element, setLog, setLive, setBusy } = start(opening);
    setBusy(true);
    setLive({ ...emptyLive, drafts: [draft("Str")] });
    await vi.waitFor(() => expect(element.querySelector(".work-body .assistant.draft .md")?.textContent).toBe("Str"));
    expect(element.querySelector(".work")?.classList.contains("live")).toBe(true);
    const logged = markdownDraws.get("Logged answer");
    setLive({ ...emptyLive, drafts: [draft("Streaming")] });
    await vi.waitFor(() => expect(element.querySelector(".assistant.draft .md")?.textContent).toBe("Streaming"));
    setLive({ ...emptyLive, drafts: [draft("Streaming on")] });
    await vi.waitFor(() => expect(element.querySelector(".assistant.draft .md")?.textContent).toBe("Streaming on"));
    expect(markdownDraws.get("Logged answer")).toBe(logged);
    setLog(
      branch(
        ...opening,
        { type: "message", turnId: "t2", stepId: "d1", message: assistant([{ type: "text", text: "Streaming on" }]) } as EventData,
        { type: "turn-end", turnId: "t2", reason: "done" } as EventData,
      ),
    );
    setLive(emptyLive);
    setBusy(false);
    await vi.waitFor(() => expect(element.querySelector(".assistant.draft")).toBeNull());
    expect([...element.querySelectorAll(".turn .assistant > .md")].map((md) => md.textContent)).toEqual(["Logged answer", "Streaming on"]);
  });

  test("a tool call and a thought open in place", async () => {
    const { element } = start([
      { type: "turn-start", turnId: "t1" },
      user("go", "t1"),
      {
        type: "message",
        turnId: "t1",
        stepId: "s1",
        message: assistant([
          { type: "thinking", thinking: "**Planning**\n\nLet me look." },
          { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
        ]),
      },
      {
        type: "message",
        turnId: "t1",
        stepId: "s1",
        message: { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "a.txt" }], isError: false, timestamp: 0 },
      },
      { type: "message", turnId: "t1", stepId: "s2", message: assistant([{ type: "text", text: "Done" }]) },
      { type: "turn-end", turnId: "t1", reason: "done" },
    ] as EventData[]);
    const work = await vi.waitFor(() => {
      const found = element.querySelector<HTMLButtonElement>(".work-head");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(work.getAttribute("aria-expanded")).toBe("false");
    work.click();
    const tool = await vi.waitFor(() => {
      const found = element.querySelector<HTMLButtonElement>(".work-body .tool-head");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(element.querySelector(".work-body .tool-primary")?.textContent).toBe("ls");
    tool.click();
    await vi.waitFor(() => expect(element.querySelector(".work-body .tool.open .tool-body .output pre")?.textContent).toBe("a.txt"));
    const thought = element.querySelector<HTMLButtonElement>(".work-body .thinking-head")!;
    expect(thought.textContent).toContain("Planning");
    thought.click();
    await vi.waitFor(() => expect(element.querySelector(".thinking.open .thinking-body")?.textContent).toContain("Let me look."));
  });

  test("finds in the thread from its action, and closes on Escape", async () => {
    const { element, slots } = start([
      { type: "turn-start", turnId: "t1" },
      user("where is the apple", "t1"),
      { type: "message", turnId: "t1", stepId: "s1", message: assistant([{ type: "text", text: "An apple, and another apple" }]) },
      { type: "turn-end", turnId: "t1", reason: "done" },
    ] as EventData[]);
    await vi.waitFor(() => expect(element.querySelector(".turn .assistant")).not.toBeNull());
    const find = slots.list(Actions).find((action) => action.id === "thread.find")!;
    await vi.waitFor(() => expect(find.when?.()).toBe(true));
    find.run();
    const input = await vi.waitFor(() => {
      const found = element.querySelector<HTMLInputElement>(".chat-find input.chat-find-input");
      expect(found).not.toBeNull();
      return found!;
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    input.value = "apple";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector(".chat-find-count")?.textContent).toBe("1/3"));
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(element.querySelector(".chat-find-count")?.textContent).toBe("2/3"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(element.querySelector(".chat-find")).toBeNull());
  });

  test("a long thread draws its last turns, and find counts and goes to matches in the turns it leaves out", async () => {
    const events: EventData[] = [];
    for (let n = 1; n <= 40; n++)
      events.push(
        { type: "turn-start", turnId: `t${n}` },
        user(`question ${n}`, `t${n}`),
        {
          type: "message",
          turnId: `t${n}`,
          stepId: `s${n}`,
          message: assistant([{ type: "text", text: n % 10 === 5 ? `an apple in turn ${n}` : `answer ${n}` }]),
        },
        { type: "turn-end", turnId: `t${n}`, reason: "done" },
      );
    const { element, slots } = start(events);
    const drawn = () => [...element.querySelectorAll<HTMLElement>(".transcript > .turn")].map((turn) => turn.dataset.turn);
    // Every turn drawn since, as going to a match draws its turn.
    const placed = new Set<string>();
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) if (node instanceof HTMLElement && node.matches(".turn") && node.dataset.turn) placed.add(node.dataset.turn);
    });
    observer.observe(element, { childList: true, subtree: true });
    ends.push(() => observer.disconnect());
    await vi.waitFor(() => expect(drawn().at(-1)).toBe("t40"));
    expect(drawn().length).toBeLessThan(20);
    expect(drawn()).not.toContain("t25");
    expect(element.querySelector(".transcript > .transcript-space[aria-hidden='true']")).not.toBeNull();
    // The rail has a tick for every prompt, drawn or not.
    await vi.waitFor(() => expect(element.querySelectorAll(".prompt-rail .prompt-tick")).toHaveLength(40));

    const find = slots.list(Actions).find((action) => action.id === "thread.find")!;
    await vi.waitFor(() => expect(find.when?.()).toBe(true));
    find.run();
    const input = await vi.waitFor(() => {
      const found = element.querySelector<HTMLInputElement>(".chat-find input.chat-find-input");
      expect(found).not.toBeNull();
      return found!;
    });
    placed.clear();
    input.value = "apple";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector(".chat-find-count")?.textContent).toBe("1/4"));
    await vi.waitFor(() => expect(placed.has("t5")).toBe(true));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(element.querySelector(".chat-find-count")?.textContent).toBe("2/4"));
    await vi.waitFor(() => expect(placed.has("t15")).toBe(true));
    expect(element.querySelector(".chat-find-count")?.textContent).toBe("2/4");
  });

  test("find follows a turn as it streams, searching again only that turn", async () => {
    const events: EventData[] = [];
    for (let n = 1; n <= 40; n++)
      events.push(
        { type: "turn-start", turnId: `t${n}` },
        user(`question ${n}`, `t${n}`),
        {
          type: "message",
          turnId: `t${n}`,
          stepId: `s${n}`,
          message: assistant([{ type: "text", text: n % 10 === 5 ? `an apple in turn ${n}` : `answer ${n}` }]),
        },
        { type: "turn-end", turnId: `t${n}`, reason: "done" },
      );
    events.push({ type: "turn-start", turnId: "t41" }, user("question 41", "t41"));
    const { element, slots, setLive, setBusy } = start(events);
    setBusy(true);
    await vi.waitFor(() => expect(element.querySelector('.transcript > .turn[data-turn="t41"]')).not.toBeNull());
    const find = slots.list(Actions).find((action) => action.id === "thread.find")!;
    await vi.waitFor(() => expect(find.when?.()).toBe(true));
    find.run();
    const input = await vi.waitFor(() => {
      const found = element.querySelector<HTMLInputElement>(".chat-find input.chat-find-input");
      expect(found).not.toBeNull();
      return found!;
    });
    input.value = "apple";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(element.querySelector(".chat-find-count")?.textContent).toBe("1/4"));
    // Each search reads the text of what it searches again: count those reads as the turn streams.
    const walk = vi.spyOn(document, "createTreeWalker");
    const stream = (text: string, seq: number) =>
      setLive({ ...emptyLive, drafts: [{ turnId: "t41", stepId: "d1", blocks: [{ kind: "text", text }], finished: false, seq }] });
    stream("an apple", 1);
    await vi.waitFor(() => expect(element.querySelector(".chat-find-count")?.textContent).toBe("1/5"));
    stream("an apple, then another apple", 2);
    await vi.waitFor(() => expect(element.querySelector(".chat-find-count")?.textContent).toBe("1/6"));
    // The streaming turn, read once a step (and the rest of the transcript once, as the step first showed).
    expect(walk.mock.calls.length).toBeLessThanOrEqual(3);
    walk.mockRestore();
  });

  test("a call's display is drawn once under the fold, and one that draws nothing takes no room", async () => {
    let mounts = 0;
    const Page = view<{ readonly id: string }>("Page", (h, props) =>
      h.figure.attr("title", props.id).onMount(
        ref(() => {
          mounts++;
        }),
      ),
    );
    const Quiet = view("Quiet", () => null);
    const call = (id: string, name: string) => ({ type: "toolCall" as const, id, name, arguments: {} });
    const result = (id: string, name: string, stepId: string) => ({
      type: "message",
      turnId: "t1",
      stepId,
      message: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: 0 },
    });
    const events = [
      { type: "turn-start", turnId: "t1" },
      user("draw", "t1"),
      { type: "message", turnId: "t1", stepId: "s1", message: assistant([call("p1", "page")]) },
      result("p1", "page", "s1"),
      { type: "message", turnId: "t1", stepId: "s2", message: assistant([call("q1", "quiet")]) },
      result("q1", "quiet", "s2"),
    ] as EventData[];
    const { element, slots, setLog, setLive, setBusy } = start(events);
    slots.add(ToolViews, { id: "page", display: Page });
    slots.add(ToolViews, { id: "quiet", display: Quiet });
    setBusy(true);
    await vi.waitFor(() => expect(element.querySelectorAll(".turn .tool-display")).toHaveLength(2));
    await vi.waitFor(() => expect(mounts).toBe(1));
    const [page, quiet] = element.querySelectorAll<HTMLElement>(".turn .tool-display");
    // Whether a box shows follows what it holds through a MutationObserver, which reports after the draw.
    await vi.waitFor(() => expect(page?.hidden).toBe(false));
    expect(page?.closest(".work-body")).toBeNull();
    await vi.waitFor(() => expect(quiet?.hidden).toBe(true));
    setLive({ ...emptyLive, drafts: [{ turnId: "t1", stepId: "s3", blocks: [{ kind: "text", text: "Here" }], finished: false, seq: 1 }] });
    await vi.waitFor(() => expect(element.querySelector(".assistant.draft .md")?.textContent).toBe("Here"));
    setLog(
      branch(
        ...events,
        { type: "message", turnId: "t1", stepId: "s3", message: assistant([{ type: "text", text: "Here it is" }]) } as EventData,
        { type: "turn-end", turnId: "t1", reason: "done" } as EventData,
      ),
    );
    setLive(emptyLive);
    setBusy(false);
    await vi.waitFor(() => expect(element.querySelector(".turn > .assistant > .md")?.textContent).toBe("Here it is"));
    expect(element.querySelector(".turn figure")?.getAttribute("title")).toBe("p1");
    expect(mounts).toBe(1);
  });
});
