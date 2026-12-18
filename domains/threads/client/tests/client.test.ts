import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentChannels } from "@lemma/agent";
import type { PromptOutcome } from "@lemma/agent";
import { NewThreadRoute, SessionChannels, ThreadRoute } from "@lemma/sessions";
import type { SessionInfo } from "@lemma/sessions";
import { ThreadHolds, upsertSession } from "@lemma/threads";
import type { ThreadHold, ThreadsService } from "@lemma/threads";
import { extendWebPlugin, root, signal } from "@lemma/web";
import type { SlotsService, WebPluginDefinition } from "@lemma/web";
import threadsClient from "../src/index.ts";
import { MADE_KEY } from "../src/blank.ts";
import { browser, fakeClient, handle, info, settle } from "./fakes.ts";

let definition: WebPluginDefinition<any, any, any> | undefined;
extendWebPlugin(threadsClient, (found) => (definition = found));

const ends: (() => void)[] = [];

/** A promise the test settles. */
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

/** The address as a signal, with the two routes the client reads: a thread's (`/threads/<id>`) and the new-thread page's (`/`). */
const fakeRouter = () => {
  const [path, setPath] = signal("/settings");
  const matchFor = (at: string) => {
    const thread = /^\/threads\/([^/]+)/.exec(at);
    if (thread !== null) return { status: "matched", route: ThreadRoute, params: { id: thread[1]! }, search: {} };
    if (at === "/") return { status: "matched", route: NewThreadRoute, params: {}, search: {} };
    return { status: "matched", route: { id: "settings" }, params: {}, search: {} };
  };
  const href = (route: { readonly id: string }, params: { readonly id?: string }) => (route.id === ThreadRoute.id ? `/threads/${params.id}` : "/");
  const router = {
    location: () => ({ pathname: path() }),
    match: () => matchFor(path()),
    matchOf: (route: { readonly id: string }) => {
      const match = matchFor(path());
      return match.route.id === route.id ? { params: match.params, search: {} } : undefined;
    },
    href,
    navigate: (to: string | { readonly id: string }, params?: { readonly id?: string }) => {
      setPath(typeof to === "string" ? to : href(to, params ?? {}));
      return true;
    },
    block: () => () => {},
  };
  return { router, path, setPath };
};

/** A prompt `agent.prompt` was asked to place, and what answers it. */
interface Placing {
  readonly payload: { readonly sessionId: string; readonly requestId: string };
  readonly answer: (outcome: PromptOutcome) => void;
}

/**
 * The client plugin over a fake host that lists `threads`, makes, moves, marks, and deletes sessions, and holds each
 * `agent.prompt` and `agent.running` call for the test to answer. `made`: the blank threads this tab made.
 */
const setup = async (
  threads: readonly SessionInfo[],
  options: { readonly made?: readonly string[]; readonly listed?: Promise<void>; readonly path?: string } = {},
) => {
  const page = browser();
  if (options.made !== undefined) page.session.set(MADE_KEY, JSON.stringify(options.made));
  const host = fakeClient();
  let sessions = threads;
  let made = 0;
  // The list answers once `listed` settles, if given.
  host.answer(SessionChannels.list.id, () => (options.listed ?? Promise.resolve()).then(() => sessions));
  host.answer(SessionChannels.create.id, ({ cwd }: { cwd?: string }) => {
    const created = info(`new${++made}`, { cwd: cwd ?? "/host", createdAt: 10 + made });
    sessions = upsertSession(sessions, created);
    return created;
  });
  host.answer(SessionChannels.relocate.id, ({ sessionId, cwd }: { sessionId: string; cwd: string }) => {
    const moved = { ...sessions.find((session) => session.id === sessionId)!, cwd };
    sessions = upsertSession(sessions, moved);
    return moved;
  });
  host.answer(SessionChannels.mark.id, ({ sessionId }: { sessionId: string }) => sessions.find((session) => session.id === sessionId));
  host.answer(SessionChannels.delete.id, () => null);
  const placing: Placing[] = [];
  host.answer(AgentChannels.prompt.id, (payload: Placing["payload"]) => {
    const outcome = deferred<PromptOutcome>();
    placing.push({ payload, answer: outcome.resolve });
    return outcome.promise;
  });
  const asked: ((running: readonly string[]) => void)[] = [];
  host.answer(AgentChannels.running.id, () => {
    const running = deferred<readonly string[]>();
    asked.push(running.resolve);
    return running.promise;
  });
  const address = fakeRouter();
  if (options.path !== undefined) address.setPath(options.path);
  const [holds, setHolds] = signal<readonly ThreadHold[]>([]);
  const slots = { list: (slot: unknown) => (slot === ThreadHolds ? holds() : []), add: () => () => {} } as unknown as SlotsService;
  const notify = { report: vi.fn(), toast: vi.fn() };
  const plugin = handle();
  const client: ThreadsService = root((dispose) => {
    ends.push(dispose, plugin.stop);
    return (definition!.setup({ client: host.client, notify, router: address.router, slots }, plugin.plugin as never) as { threads: ThreadsService }).threads;
  });
  host.open(SessionChannels.changes.id)[0]!.push({ type: "subscribed" });
  /** The client's own `agent.activity`: every thread's turns. */
  const activity = host.open(AgentChannels.activity.id)[0]!;
  activity.push({ type: "subscribed", running: [] });
  await settle();
  return {
    host,
    threads: client,
    address,
    activity,
    placing,
    asked,
    notify,
    setHolds,
    /** Goes to `path`, and lets the thread there load. */
    go: async (path: string) => {
      address.setPath(path);
      await settle();
      for (const log of host.open(SessionChannels.log.id)) log.push({ type: "subscribed", events: [] });
      await settle();
    },
    /** What sending waits for before it asks the agent: the prompt's own `agent.activity`, subscribed; and the new thread's log, loaded. */
    open: async () => {
      await settle();
      for (const log of host.open(SessionChannels.log.id)) log.push({ type: "subscribed", events: [] });
      await settle();
      host.open(AgentChannels.activity.id).at(-1)!.push({ type: "subscribed", running: [] });
      await settle();
    },
  };
};

const prompt = (text: string) => [{ type: "text" as const, text }];

afterEach(() => {
  for (const end of ends.splice(0)) end();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("sending", () => {
  it("waits for the thread its address names while the list loads: not blank, and sending nothing to a new thread", async () => {
    const listed = deferred<void>();
    // A reload of a thread's page: the address names it before the list says it is there.
    const h = await setup([info("B", { lastSeq: 4 })], { listed: listed.promise, path: "/threads/B" });
    expect(h.threads.loaded()).toBe(false);
    expect(h.threads.activeId()).toBeUndefined();
    expect(h.threads.blank()).toBe(false);
    expect(await h.threads.send(prompt("hello"), { to: "" })).toBe(false);
    expect(h.host.made(SessionChannels.create.id)).toEqual([]);
    listed.resolve();
    await settle();
    expect(h.threads.activeId()).toBe("B");
    expect(h.threads.blank()).toBe(false);
  });

  it("sends a blank thread's first prompt to that thread, moved to its worktree, though another shows by then", async () => {
    const h = await setup([info("A"), info("B", { lastSeq: 4 })], { made: ["A"] });
    await h.go("/threads/A");
    // The composer keeps it while its worktree is made.
    h.setHolds([{ holds: (id) => id === "A" }]);
    await h.go("/threads/B");
    const sending = h.threads.send(prompt("start"), { to: "A", cwd: "/work/start" });
    await h.open();
    expect(h.host.made(SessionChannels.relocate.id)).toEqual([{ sessionId: "A", cwd: "/work/start" }]);
    expect(h.placing.map((placed) => placed.payload.sessionId)).toEqual(["A"]);
    expect(h.address.path()).toBe("/threads/B");
    h.placing[0]!.answer({ kind: "placed" });
    expect(await sending).toBe(true);
  });

  it("starts a thread for a prompt from the new-thread page, gone to unless another thread was opened since", async () => {
    const h = await setup([info("B", { lastSeq: 4 })]);
    await h.go("/");
    const told: string[] = [];
    const first = h.threads.send(prompt("one"), { to: "", onThread: (id) => void told.push(id) });
    await h.open();
    expect(h.placing.map((placed) => placed.payload.sessionId)).toEqual(["new1"]);
    expect(h.address.path()).toBe("/threads/new1");
    h.placing[0]!.answer({ kind: "placed" });
    await first;

    await h.go("/");
    const second = h.threads.send(prompt("two"), { to: "" });
    await h.go("/threads/B");
    await h.open();
    expect(h.placing.map((placed) => placed.payload.sessionId)).toEqual(["new1", "new2"]);
    expect(h.address.path()).toBe("/threads/B");
    h.placing[1]!.answer({ kind: "placed" });
    await second;
    expect(told).toEqual(["new1"]);
  });

  it("does not count a blank thread blank while its first prompt is on its way", async () => {
    const h = await setup([info("A"), info("B", { lastSeq: 4 })], { made: ["A"] });
    await h.go("/threads/A");
    expect(h.threads.blank()).toBe(true);
    const sending = h.threads.send(prompt("start"), { to: "A", cwd: "/work/start" });
    // Not while it moves to its worktree either, when leaving it would delete it.
    expect(h.threads.blank()).toBe(false);
    await h.open();
    h.placing[0]!.answer({ kind: "refused", by: "guard", reason: "no" });
    expect(await sending).toBe(false);
    h.asked[0]!([]);
    await settle();
    expect(h.threads.blank()).toBe(true);
  });

  it("keeps each thread's answer from a plugin until a prompt is sent from it or to it", async () => {
    const h = await setup([info("A", { lastSeq: 2 }), info("B", { lastSeq: 2 })]);
    await h.go("/threads/A");
    const refused = h.threads.send(prompt("no"), { to: "A" });
    await h.open();
    h.placing[0]!.answer({ kind: "refused", by: "guard", reason: "not here" });
    expect(await refused).toBe(false);
    expect(h.threads.answer()).toEqual({ sessionId: "A", kind: "refused", by: "guard", message: "not here" });
    await h.go("/threads/B");
    expect(h.threads.answer()).toBeUndefined();
    const taken = h.threads.send(prompt("yes"), { to: "B" });
    await h.open();
    h.placing[1]!.answer({ kind: "placed" });
    expect(await taken).toBe(true);
    await h.go("/threads/A");
    expect(h.threads.answer()).toMatchObject({ sessionId: "A", message: "not here" });
    h.threads.dismissAnswer();
    expect(h.threads.answer()).toBeUndefined();
  });
});

describe("running turns", () => {
  it("an older list of running turns does not undo a turn's end heard since it was asked", async () => {
    const h = await setup([info("A", { lastSeq: 2 }), info("B", { lastSeq: 2 })]);
    h.activity.push({ type: "turn-started", sessionId: "B", turnId: "tb", requestIds: [] });
    await h.go("/threads/A");
    const sending = h.threads.send(prompt("go"), { to: "A" });
    await h.open();
    const requestId = h.placing[0]!.payload.requestId;
    h.activity.push({ type: "turn-started", sessionId: "A", turnId: "ta", requestIds: [requestId] });
    h.host
      .open(AgentChannels.activity.id)
      .at(-1)
      ?.push({ type: "turn-started", sessionId: "A", turnId: "ta", requestIds: [requestId] });
    expect(await sending).toBe(true);
    h.activity.push({ type: "turn-ended", sessionId: "A", turnId: "ta", reason: "done" });
    h.placing[0]!.answer({ kind: "placed" });
    await settle();
    // Asked once A's prompt settled; B's turn ends before the answer, which the host gave before it ended.
    expect(h.asked).toHaveLength(1);
    h.activity.push({ type: "turn-ended", sessionId: "B", turnId: "tb", reason: "done" });
    expect(h.threads.running()).toEqual([]);
    h.asked[0]!(["B"]);
    await settle();
    expect(h.threads.running()).toEqual([]);
  });

  it("a list of running turns still brings in what no event told of since it was asked", async () => {
    const h = await setup([info("A", { lastSeq: 2 }), info("B", { lastSeq: 2 }), info("C", { lastSeq: 2 })]);
    h.activity.push({ type: "turn-started", sessionId: "B", turnId: "tb", requestIds: [] });
    await h.go("/threads/A");
    const sending = h.threads.send(prompt("go"), { to: "A" });
    await h.open();
    h.placing[0]!.answer({ kind: "placed" });
    expect(await sending).toBe(true);
    await settle();
    // B's end and C's start were lost (the page fell behind): the list is what says so.
    h.asked[0]!(["C"]);
    await settle();
    expect([...h.threads.running()].sort()).toEqual(["C"]);
  });
});
