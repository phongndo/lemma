import { afterEach, describe, expect, it, vi } from "vitest";
import { memo, signal } from "@lemma/web";
import { AgentChannels } from "@lemma/agent";
import type { QueuedPrompt } from "@lemma/agent";
import { SessionChannels } from "@lemma/sessions";
import type { EventData, SessionEvent, SessionInfo } from "@lemma/sessions";
import { LEAVING_MS, upsertSession } from "@lemma/threads";
import { followOpen, PRELOAD_MS, QUEUE_LIMIT, RECENT_BYTES, RECENT_THREADS } from "../src/follow.ts";
import { browser, fakeClient, handle, info, rooted, settle } from "./fakes.ts";

const event = (seq: number, data: EventData): SessionEvent => ({ seq, id: `e${seq}`, parent: seq === 1 ? null : `e${seq - 1}`, at: seq, data });
const prompt = (seq: number, requestId: string): SessionEvent =>
  event(seq, { type: "message", turnId: "turn", requestId, message: { role: "user", content: [{ type: "text", text: requestId }], timestamp: 0 } });
const queued = (requestId: string): QueuedPrompt => ({ requestId, mode: "follow-up", content: [{ type: "text", text: requestId }], at: 0 });
const text = (index: number, delta: string, seq: number) => ({
  type: "delta",
  sessionId: "s1",
  turnId: "turn",
  stepId: "step",
  seq,
  event: { type: "text-delta", index, delta },
});

const setup = () => {
  browser();
  const plugin = handle();
  const host = fakeClient();
  const [activeId, setActiveId] = signal<string>();
  const [active, setActive] = signal<SessionInfo>();
  const open = rooted(() => followOpen(plugin.plugin, host.client, { activeId, active }));
  /** Opens thread `id`, as the address naming it does. */
  const show = (id: string | undefined, extra: Partial<SessionInfo> = {}) => {
    setActive(id === undefined ? undefined : info(id, extra));
    setActiveId(id);
  };
  return { plugin, host, open, show };
};

/** The open thread followed as the client follows it: the active thread is the one `activeId` names in `list`. */
const listed = (sessions: readonly SessionInfo[]) => {
  browser();
  const plugin = handle();
  const host = fakeClient();
  const [list, setList] = signal<readonly SessionInfo[]>(sessions);
  const [activeId, setActiveId] = signal<string>();
  const active = memo(() => list().find((session) => session.id === activeId()));
  const open = rooted(() => followOpen(plugin.plugin, host.client, { activeId, active }));
  return { host, open, list, setList, setActiveId };
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the open thread", () => {
  it("follows its log from the last event it has, its branch to the leaf, and follows the next thread's in its place", async () => {
    const { host, open, show } = setup();
    show("s1");
    expect(open.log()).toEqual({ loaded: false });
    const [log] = host.open(SessionChannels.log.id);
    expect(log!.payload()).toEqual({ sessionId: "s1", after: 0 });
    log!.push({ type: "subscribed", events: [event(1, { type: "title", title: "a" })] });
    log!.push({ type: "appended", event: event(2, { type: "title", title: "b" }) });
    expect(open.log()).toEqual({ loaded: true });
    expect(open.branch().map((each) => each.id)).toEqual(["e1", "e2"]);
    await open.opened();
    // Opened again (a reconnect), it asks for what came after the last event it has.
    expect(log!.payload()).toEqual({ sessionId: "s1", after: 2 });
    // Its answer leaves the log's state as it was: what follows it (a linked prompt gone to) is not done again.
    const state = open.log();
    log!.push({ type: "subscribed", events: [] });
    expect(open.log()).toBe(state);
    show("s2");
    expect(log!.closed).toBe(true);
    expect(open.branch()).toEqual([]);
    expect(host.open(SessionChannels.log.id).map((stream) => stream.payload())).toEqual([{ sessionId: "s2", after: 0 }]);
    expect(host.open(AgentChannels.output.id).map((stream) => stream.payload())).toEqual([{ sessionId: "s2" }]);
  });

  it("says what ends its log, unless following it carries on by itself", () => {
    const { host, open, show } = setup();
    show("s1");
    const [log] = host.open(SessionChannels.log.id);
    log!.end(new Error("connection lost"));
    expect(open.log()).toEqual({ loaded: false });
  });

  it("opens with a log preloaded while it was fresh", async () => {
    const { host, open, show } = setup();
    host.answer(SessionChannels.events.id, () => [event(1, { type: "title", title: "early" })]);
    open.preload("s1");
    open.preload("s1");
    expect(host.made(SessionChannels.events.id)).toEqual([{ sessionId: "s1" }]);
    show("s1");
    await settle();
    expect(open.branch().map((each) => each.id)).toEqual(["e1"]);
    expect(host.open(SessionChannels.log.id)[0]!.payload()).toEqual({ sessionId: "s1", after: 1 });
    // Once stale, a preload is not used: the log is read whole.
    open.preload("s2");
    vi.advanceTimersByTime(PRELOAD_MS);
    show("s2");
    await settle();
    expect(open.branch()).toEqual([]);
  });

  it("opens a thread left lately with its log at once, and follows on from its last event", () => {
    const { host, open, show } = setup();
    show("s1", { lastSeq: 2 });
    host
      .open(SessionChannels.log.id)[0]!
      .push({ type: "subscribed", events: [event(1, { type: "title", title: "a" }), event(2, { type: "title", title: "b" })] });
    show("s2");
    host.open(SessionChannels.log.id)[0]!.push({ type: "subscribed", events: [event(1, { type: "title", title: "other" })] });
    // Back: shown in the same task, with no wait on the host, and asked only for what came after.
    show("s1", { lastSeq: 3 });
    expect(open.log()).toEqual({ loaded: true });
    expect(open.branch().map((each) => each.id)).toEqual(["e1", "e2"]);
    // The fake lists the streams still open: the thread's own, now.
    const again = host.open(SessionChannels.log.id)[0]!;
    expect(again.payload()).toEqual({ sessionId: "s1", after: 2 });
    again.push({ type: "subscribed", events: [event(3, { type: "title", title: "c" })] });
    expect(open.branch().map((each) => each.id)).toEqual(["e1", "e2", "e3"]);
  });

  it("reads a thread left lately whole when the host's log is behind what was kept, or damaged", () => {
    const { host, open, show } = setup();
    const visit = (id: string) => {
      show(id, { lastSeq: 2 });
      host
        .open(SessionChannels.log.id)[0]!
        .push({ type: "subscribed", events: [event(1, { type: "title", title: "a" }), event(2, { type: "title", title: "b" })] });
    };
    visit("s1");
    visit("s2");
    visit("s3");
    // Its log reads shorter on the host: what was kept is not it.
    show("s1", { lastSeq: 1 });
    expect(open.log()).toEqual({ loaded: false });
    expect(host.open(SessionChannels.log.id)[0]!.payload()).toEqual({ sessionId: "s1", after: 0 });
    // Damaged: the host reads it up to the damage, which may be before what was kept.
    show("s2", { lastSeq: 2, damaged: { line: 2, reason: "unreadable" } });
    expect(open.log()).toEqual({ loaded: false });
    expect(host.open(SessionChannels.log.id)[0]!.payload()).toEqual({ sessionId: "s2", after: 0 });
    // `s3`, kept as it was left and still current, opens at once.
    show("s3", { lastSeq: 2 });
    expect(open.log()).toEqual({ loaded: true });
  });

  it("reads a thread left lately whole once the host says it found it damaged, though it reads less than listed", () => {
    const { host, open, list, setList, setActiveId } = listed([info("s1", { lastSeq: 5, updatedAt: 5 }), info("s2", { lastSeq: 1, updatedAt: 1 })]);
    setActiveId("s1");
    host.open(SessionChannels.log.id)[0]!.push({ type: "subscribed", events: [1, 2, 3, 4, 5].map((seq) => event(seq, { type: "title", title: `t${seq}` })) });
    setActiveId("s2");
    // Meanwhile the host opens s1 and finds it damaged after its second event: it reads, and serves, two.
    setList((all) => upsertSession(all, { ...all[0]!, lastSeq: 2, updatedAt: 2, damaged: { line: 3, reason: "unknown parent" } }));
    expect(list()[0]!.damaged).toBeDefined();
    setActiveId("s1");
    expect(open.log()).toEqual({ loaded: false });
    expect(host.open(SessionChannels.log.id)[0]!.payload()).toEqual({ sessionId: "s1", after: 0 });
  });

  it("reads the thread shown whole once the host says it found it damaged before what it shows", () => {
    const { host, open, setList, setActiveId } = listed([info("s1", { lastSeq: 5, updatedAt: 5 })]);
    setActiveId("s1");
    host.open(SessionChannels.log.id)[0]!.push({ type: "subscribed", events: [1, 2, 3, 4, 5].map((seq) => event(seq, { type: "title", title: `t${seq}` })) });
    expect(open.branch()).toHaveLength(5);
    setList((all) => upsertSession(all, { ...all[0]!, lastSeq: 2, updatedAt: 2, damaged: { line: 3, reason: "unknown parent" } }));
    // What it showed past the damage is no longer the host's: read again from the start.
    const again = host.open(SessionChannels.log.id);
    expect(again.map((stream) => stream.payload())).toEqual([{ sessionId: "s1", after: 0 }]);
    again[0]!.push({ type: "subscribed", events: [1, 2].map((seq) => event(seq, { type: "title", title: `t${seq}` })) });
    expect(open.branch().map((each) => each.id)).toEqual(["e1", "e2"]);
    expect(open.log()).toEqual({ loaded: true });
  });

  it("keeps the logs of threads left lately within a size, the oldest left going first", () => {
    const { host, open, show } = setup();
    /** A prompt with an image of `size` characters of base64, as a screenshot is. */
    const shot = (seq: number, size: number) =>
      event(seq, {
        type: "message",
        turnId: "turn",
        message: { role: "user", content: [{ type: "image", data: "A".repeat(size), mimeType: "image/png" }], timestamp: 0 },
      });
    const visit = (id: string, size: number) => {
      show(id, { lastSeq: 1 });
      host
        .open(SessionChannels.log.id)
        .at(-1)!
        .push({ type: "subscribed", events: [shot(1, size)] });
    };
    // Each about 60% of what is kept: the second left pushes the first out.
    visit("s1", RECENT_BYTES * 0.6);
    visit("s2", RECENT_BYTES * 0.6);
    visit("s3", 10);
    show("s1", { lastSeq: 1 });
    expect(open.log()).toEqual({ loaded: false });
    show("s2", { lastSeq: 1 });
    expect(open.log()).toEqual({ loaded: true });
    // One past what is kept, all told, is not kept at all.
    visit("s4", RECENT_BYTES + 1);
    show("s5");
    show("s4", { lastSeq: 1 });
    expect(open.log()).toEqual({ loaded: false });
  });

  it("keeps the logs of a few threads left lately, the latest", () => {
    const { host, open, show } = setup();
    const visit = (id: string) => {
      show(id, { lastSeq: 1 });
      host
        .open(SessionChannels.log.id)
        .at(-1)!
        .push({ type: "subscribed", events: [event(1, { type: "title", title: id })] });
    };
    for (let n = 0; n <= RECENT_THREADS + 1; n++) visit(`s${n}`);
    // The first left has gone from what is kept; the latest left is there.
    show("s0", { lastSeq: 1 });
    expect(open.log()).toEqual({ loaded: false });
    show(`s${RECENT_THREADS}`, { lastSeq: 1 });
    expect(open.log()).toEqual({ loaded: true });
  });

  it("applies the model's output once a frame, at once past the queue limit, and goes on from the agent's view", () => {
    const { host, open, show } = setup();
    show("s1");
    const [output] = host.open(AgentChannels.output.id);
    output!.push({
      type: "subscribed",
      view: {
        turnId: "turn",
        draft: { stepId: "step", seq: 1, blocks: [{ index: 0, block: { type: "text", text: "Hel" } }] },
        output: [],
        queue: [],
        queueRevision: 0,
      },
    });
    expect(open.live().drafts[0]!.blocks[0]).toEqual({ kind: "text", text: "Hel" });
    // A delta the view already holds is skipped; the next waits for a frame.
    output!.push(text(0, "Hel", 1));
    output!.push(text(0, "lo", 2));
    expect(open.live().drafts[0]!.blocks[0]).toEqual({ kind: "text", text: "Hel" });
    vi.advanceTimersByTime(16);
    expect(open.live().drafts[0]!.blocks[0]).toEqual({ kind: "text", text: "Hello" });
    for (let seq = 3; seq < 3 + QUEUE_LIMIT; seq++) output!.push(text(0, ".", seq));
    expect((open.live().drafts[0]!.blocks[0] as { readonly text: string }).text).toHaveLength(5 + QUEUE_LIMIT);
    // The turn ended, as the agent said: nothing more streams for it.
    open.turnEnded("turn");
    expect(open.live().drafts).toEqual([]);
  });

  it("keeps a prompt that left the queue waiting until the log places it, or a while; one withdrawn here goes at once", () => {
    const { host, open, show } = setup();
    show("s1");
    const [log] = host.open(SessionChannels.log.id);
    log!.push({ type: "subscribed", events: [] });
    open.reportQueue({ queue: [queued("a"), queued("b"), queued("c")], revision: 1 });
    // An older report changes nothing.
    open.reportQueue({ queue: [], revision: 0 });
    expect(open.queue().map((each) => each.requestId)).toEqual(["a", "b", "c"]);
    open.withdrawing("c");
    open.reportQueue({ queue: [], revision: 2 });
    expect(open.queue().map((each) => each.requestId)).toEqual(["a", "b"]);
    log!.push({ type: "appended", event: prompt(1, "a") });
    expect(open.queue().map((each) => each.requestId)).toEqual(["b"]);
    vi.advanceTimersByTime(LEAVING_MS);
    expect(open.queue()).toEqual([]);
  });
});
