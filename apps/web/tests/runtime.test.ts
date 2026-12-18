import { describe, expect, it, vi } from "vitest";
import type { ConnectionStatus, Host } from "@lemma/client";
import { HostError } from "@lemma/contracts";
import type { ChannelDeclaration, HostInfo, InteractionRequest, PluginStatus, RuntimeEvent } from "@lemma/contracts";
import { effect, root } from "@lemma/web";
import { createClient } from "../src/runtime/client.ts";
import { createHostPlugins } from "../src/runtime/host-plugins.ts";
import { createInteractions } from "../src/runtime/interactions.ts";
import { createNotify } from "../src/runtime/notify.ts";

/** A stream the client opened on the fake connection. */
interface Opened {
  readonly id: string;
  readonly payload: unknown;
  readonly send: (element: unknown) => void;
  /** Ends it as the host would. */
  readonly end: (error?: Error) => void;
  closed: boolean;
}

/**
 * A host connection the test drives: its status, its events, the replies its calls get, and the streams opened on it.
 * With `hold`, `info` and `plugins` wait in `held` for the test to answer them.
 */
const fakeHost = (options: { readonly hold?: boolean } = {}) => {
  let status: ConnectionStatus = { state: "connected", generation: 1, attempts: 0 };
  const statusListeners = new Set<(status: ConnectionStatus) => void>();
  const eventListeners = new Set<(event: RuntimeEvent) => void>();
  const calls: unknown[][] = [];
  const info: HostInfo = { version: "0", cwd: "/work", home: "/home", composition: { id: "c", plugins: [] }, runtime: ["lemma/Paths"] };
  let plugins: readonly PluginStatus[] = [];
  /** Each `interaction.list` call's reply, resolved by the test. */
  const lists: ((requests: readonly InteractionRequest[]) => void)[] = [];
  /** Each answer's and dismissal's reply, settled by the test. */
  const replies: { readonly resolve: () => void; readonly reject: (error: unknown) => void }[] = [];
  const answerReply = () => new Promise<void>((resolve, reject) => replies.push({ resolve, reject }));
  const opened: Opened[] = [];
  const held: { readonly call: "info" | "plugins"; readonly answer: (value: unknown) => void }[] = [];
  const reply = <A>(call: "info" | "plugins", value: A): Promise<A> => {
    calls.push([call]);
    return options.hold === true ? new Promise<A>((resolve) => held.push({ call, answer: (given) => resolve(given as A) })) : Promise.resolve(value);
  };
  const host = {
    channel: {
      open: (target: string | ChannelDeclaration, payload: unknown, onElement: (element: unknown) => void, onEnd?: (error?: Error) => void) => {
        const stream: Opened = {
          id: typeof target === "string" ? target : target.id,
          payload,
          send: (element) => !stream.closed && onElement(element),
          end: (error) => {
            if (stream.closed) return;
            stream.closed = true;
            onEnd?.(error);
          },
          closed: false,
        };
        opened.push(stream);
        return () => void (stream.closed = true);
      },
    },
    status: () => status,
    onStatus: (listener: (status: ConnectionStatus) => void) => {
      statusListeners.add(listener);
      listener(status);
      return () => void statusListeners.delete(listener);
    },
    onEvent: (listener: (event: RuntimeEvent) => void) => {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
    host: {
      info: () => reply("info", info),
      plugins: () => reply("plugins", plugins),
      configure: async (rows: unknown, options: unknown) => (calls.push(["configure", rows, options]), { started: [], restarted: [], stopped: [] }),
    },
    interaction: {
      list: () => new Promise<readonly InteractionRequest[]>((resolve) => lists.push(resolve)),
      answer: (id: string, answer: unknown) => (calls.push(["answer", id, answer]), answerReply()),
      dismiss: (id: string) => (calls.push(["dismiss", id]), answerReply()),
    },
  };
  return {
    host: host as unknown as Host,
    calls,
    lists,
    replies,
    opened,
    held,
    setPlugins: (next: readonly PluginStatus[]) => void (plugins = next),
    setStatus: (next: Partial<ConnectionStatus>) => {
      // A fake's statuses are what each test says, whichever fields they mix.
      status = { ...status, ...next } as ConnectionStatus;
      for (const listener of statusListeners) listener(status);
    },
    emit: (event: RuntimeEvent) => {
      for (const listener of eventListeners) listener(event);
    },
    listeners: () => statusListeners.size + eventListeners.size,
  };
};

/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

const confirm = (id: string): InteractionRequest => ({ type: "confirm", id, title: `Question ${id}` });
const plugin = (id: string, fields: Partial<PluginStatus> = {}): PluginStatus => ({
  id,
  source: "bundled",
  enabled: true,
  state: "active",
  provides: [],
  requires: [],
  ...fields,
});

describe("createClient", () => {
  it("resyncs now and on each new connection, once per generation, and one failing resync leaves the others", async () => {
    const fake = fakeHost();
    const { client, dispose } = createClient(fake.host);
    const synced: string[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    client.onConnect(() => {
      throw new Error("broken model");
    });
    const stop = client.onConnect(() => void synced.push("a"));
    expect(synced).toEqual(["a"]);
    await vi.waitFor(() => expect(client.info()?.runtime).toEqual(["lemma/Paths"]));
    fake.setStatus({ state: "reconnecting" });
    expect(client.connected()).toBe(false);
    fake.setStatus({ state: "connected", generation: 2 });
    // The same connection again is no new one.
    fake.setStatus({ state: "connected", generation: 2 });
    expect(synced).toEqual(["a", "a"]);
    expect(errors).toHaveBeenCalledTimes(2);
    stop();
    fake.setStatus({ state: "connected", generation: 3 });
    expect(synced).toEqual(["a", "a"]);
    expect(fake.calls.filter(([call]) => call === "info")).toHaveLength(3);
    dispose();
    expect(fake.listeners()).toBe(0);
    errors.mockRestore();
  });

  it("keeps the newest connection's host info, however late an older connection's answer comes", async () => {
    const fake = fakeHost({ hold: true });
    const { client } = createClient(fake.host);
    await vi.waitFor(() => expect(fake.held).toHaveLength(1));
    fake.setStatus({ state: "reconnecting" });
    fake.setStatus({ state: "connected", generation: 2 });
    expect(fake.held).toHaveLength(2);
    const info = (runtime: readonly string[]) => ({ version: "0", cwd: "/work", home: "/home", composition: { id: "c", plugins: [] }, runtime });
    fake.held[1]!.answer(info(["lemma/New"]));
    await vi.waitFor(() => expect(client.info()?.runtime).toEqual(["lemma/New"]));
    fake.held[0]!.answer(info(["lemma/Old"]));
    await settled();
    expect(client.info()?.runtime).toEqual(["lemma/New"]);
  });

  it("follows a stream over the page's connection: opened while connected, and again after a reconnect and when withdrawn", () => {
    const fake = fakeHost();
    const { client } = createClient(fake.host);
    const elements: unknown[] = [];
    const close = client.follow("test.feed", undefined, (element) => void elements.push(element));
    expect(fake.opened.map((stream) => stream.id)).toEqual(["test.feed"]);
    fake.opened[0]!.send("a");
    fake.opened[0]!.end(new HostError({ code: "Withdrawn", subject: "test.feed", message: "withdrawn" }));
    expect(fake.opened).toHaveLength(2);
    fake.setStatus({ state: "reconnecting" });
    fake.opened[1]!.end(new Error("Error in socket"));
    fake.setStatus({ state: "connected", generation: 2 });
    expect(fake.opened).toHaveLength(3);
    expect(elements).toEqual(["a"]);
    close();
    expect(fake.opened[2]!.closed).toBe(true);
  });
});

describe("createNotify", () => {
  it("keeps the app's messages and the host's notices until dismissed, and leaves showing them to a plugin", () => {
    const fake = fakeHost();
    const { client } = createClient(fake.host);
    const { notify, dispose } = createNotify(client);
    const first = notify.toast({ level: "info", message: "saved" });
    fake.emit({
      type: "notice",
      notice: { level: "warning", message: "open this", links: [{ url: "https://example.com" }], origin: "session:x" },
    });
    notify.report(new Error("boom"), "Sync failed");
    expect(notify.toasts()).toEqual([
      { id: first, level: "info", message: "saved" },
      { id: first + 1, level: "warning", message: "open this", links: [{ url: "https://example.com" }], origin: "session:x" },
      { id: first + 2, level: "error", message: "Sync failed: boom" },
    ]);
    notify.dismiss(first);
    notify.dismissWhere((toast) => toast.origin === "session:x");
    expect(notify.toasts().map((toast) => toast.message)).toEqual(["Sync failed: boom"]);
    // With nothing dismissing them, the latest 50 stay.
    for (let index = 0; index < 60; index++) notify.toast({ level: "info", message: `m${index}` });
    expect(notify.toasts()).toHaveLength(50);
    expect(notify.toasts()[0]?.message).toBe("m10");
    dispose();
    fake.emit({ type: "notice", notice: { level: "info", message: "unheard" } });
    expect(notify.toasts().at(-1)?.message).toBe("m59");
  });

  it("claims messages for a view of their own, each claim released alone", () => {
    const { notify } = createNotify(createClient(fakeHost().host).client);
    const login = notify.toast({ level: "info", message: "work", origin: "session:x" });
    const plain = notify.toast({ level: "info", message: "plain" });
    const byId = (id: number) => notify.toasts().find((toast) => toast.id === id)!;
    const release = notify.claim((toast) => toast.origin === "session:x");
    const again = notify.claim((toast) => toast.origin === "session:x");
    expect([notify.claimed(byId(login)), notify.claimed(byId(plain))]).toEqual([true, false]);
    release();
    expect(notify.claimed(byId(login))).toBe(true);
    again();
    expect(notify.claimed(byId(login))).toBe(false);
  });
});

describe("createInteractions", () => {
  it("follows questions asked and closed, reads the ones waiting on each connection, and drops them while reconnecting", async () => {
    const fake = fakeHost();
    const { client } = createClient(fake.host);
    const { notify } = createNotify(client);
    const { interactions, dispose } = createInteractions(fake.host, client, notify);
    const ids = () => interactions.open().map((request) => request.id);
    fake.emit({ type: "interaction", request: confirm("a") });
    // The first connection's list is on its way; "b" closes before it arrives, so the reply cannot bring it back.
    fake.emit({ type: "interaction", request: confirm("b") });
    fake.emit({ type: "interaction-closed", id: "b" });
    fake.lists[0]!([confirm("waiting"), confirm("a"), confirm("b")]);
    await vi.waitFor(() => expect(ids()).toEqual(["waiting", "a"]));
    interactions.answer("a", { type: "confirm", value: true });
    interactions.dismiss("waiting");
    expect(fake.calls.filter(([call]) => call === "answer" || call === "dismiss")).toEqual([
      ["answer", "a", { type: "confirm", value: true }],
      ["dismiss", "waiting"],
    ]);
    for (const each of fake.replies) each.resolve();
    await vi.waitFor(() => expect(ids()).toEqual([]));
    fake.emit({ type: "interaction", request: confirm("c") });
    fake.setStatus({ state: "reconnecting" });
    expect(ids()).toEqual([]);
    fake.setStatus({ state: "connected", generation: 2 });
    fake.lists[1]!([confirm("c")]);
    await vi.waitFor(() => expect(ids()).toEqual(["c"]));
    const release = interactions.claim((request) => request.id === "c");
    expect(interactions.claimed(interactions.open()[0]!)).toBe(true);
    release();
    expect(interactions.claimed(interactions.open()[0]!)).toBe(false);
    dispose();
  });

  it("has loaded once the host's list applies, and never before the questions it lists show", async () => {
    const fake = fakeHost();
    const { client } = createClient(fake.host);
    const { notify } = createNotify(client);
    const { interactions, dispose } = createInteractions(fake.host, client, notify);
    const seen: string[] = [];
    const stop = root((end) => {
      effect(() => void seen.push(`${interactions.loaded()} ${interactions.open().map((request) => request.id)}`));
      return end;
    });
    // One heard as it is asked is not the list: questions asked before the page loaded may be missing yet.
    fake.emit({ type: "interaction", request: confirm("a") });
    fake.lists[0]!([confirm("waiting"), confirm("a")]);
    await vi.waitFor(() => expect(interactions.loaded()).toBe(true));
    expect(seen).toEqual(["false ", "false a", "true waiting,a"]);
    stop();
    dispose();
  });

  it("keeps a question until the host takes its reply, and keeps one the host refused to answer again", async () => {
    const fake = fakeHost();
    const { client } = createClient(fake.host);
    const { notify } = createNotify(client);
    const { interactions, dispose } = createInteractions(fake.host, client, notify);
    const ids = () => interactions.open().map((request) => request.id);
    fake.lists[0]!([]);
    fake.emit({ type: "interaction", request: confirm("a") });
    fake.emit({ type: "interaction", request: confirm("b") });
    const yes = { type: "confirm", value: true } as const;
    interactions.answer("a", yes);
    // Sent, and not yet taken: still waited on, drawn pending, and a second answer is not sent.
    expect(ids()).toEqual(["a", "b"]);
    expect(interactions.state("a")).toEqual({ _tag: "Answering", answer: yes });
    interactions.answer("a", yes);
    interactions.dismiss("a");
    expect(fake.calls.filter(([call]) => call === "answer" || call === "dismiss")).toHaveLength(1);
    // The host refuses it (a mismatch, a dropped call): it is there to answer again, saying why.
    fake.replies[0]!.reject(new HostError({ code: "Mismatch", subject: "a", message: "not one of the options" }));
    await vi.waitFor(() => expect(interactions.state("a")).toEqual({ _tag: "Failed", error: "not one of the options" }));
    expect(ids()).toEqual(["a", "b"]);
    interactions.answer("a", yes);
    expect(interactions.state("a")._tag).toBe("Answering");
    fake.replies[1]!.resolve();
    await vi.waitFor(() => expect(ids()).toEqual(["b"]));
    // A question the host no longer has (answered elsewhere, withdrawn) leaves when its dismissal is refused.
    interactions.dismiss("b");
    expect(interactions.state("b")).toEqual({ _tag: "Dismissing" });
    fake.replies[2]!.reject(new HostError({ code: "NotFound", subject: "b", message: "No open interaction" }));
    await vi.waitFor(() => expect(ids()).toEqual([]));
    dispose();
  });

  it("leaves a question read again after a reconnect alone when a reply from before it arrives", async () => {
    const fake = fakeHost();
    const { client } = createClient(fake.host);
    const { notify } = createNotify(client);
    const { interactions, dispose } = createInteractions(fake.host, client, notify);
    fake.lists[0]!([confirm("a")]);
    await vi.waitFor(() => expect(interactions.open().map((request) => request.id)).toEqual(["a"]));
    interactions.answer("a", { type: "confirm", value: true });
    fake.setStatus({ state: "reconnecting" });
    fake.setStatus({ state: "connected", generation: 2 });
    fake.lists[1]!([confirm("a")]);
    await vi.waitFor(() => expect(interactions.open().map((request) => request.id)).toEqual(["a"]));
    expect(interactions.state("a")).toEqual({ _tag: "Open" });
    fake.replies[0]!.reject(new Error("Error in socket"));
    // Heard: the refusal is reported.
    await vi.waitFor(() => expect(notify.toasts().map((toast) => toast.message)).toEqual(["Error in socket"]));
    expect(interactions.state("a")).toEqual({ _tag: "Open" });
    dispose();
  });

  it("drops the reply of a listing that a newer one, or a dropped connection, replaced", async () => {
    const fake = fakeHost();
    const { client } = createClient(fake.host);
    const { notify } = createNotify(client);
    const { interactions, dispose } = createInteractions(fake.host, client, notify);
    const ids = () => interactions.open().map((request) => request.id);
    fake.setStatus({ state: "reconnecting" });
    fake.setStatus({ state: "connected", generation: 2 });
    fake.emit({ type: "interaction", request: confirm("now") });
    fake.emit({ type: "interaction-closed", id: "now" });
    fake.lists[1]!([confirm("fresh")]);
    await vi.waitFor(() => expect(ids()).toEqual(["fresh"]));
    // The first connection's listing arrives last: what it lists is that connection's, closed since or not.
    fake.lists[0]!([confirm("stale"), confirm("now")]);
    await settled();
    expect(ids()).toEqual(["fresh"]);
    // A listing on its way as the connection drops says nothing of the next one either.
    fake.setStatus({ state: "connected", generation: 3 });
    fake.setStatus({ state: "reconnecting" });
    fake.lists[2]!([confirm("dropped")]);
    await settled();
    expect(ids()).toEqual([]);
    dispose();
  });
});

describe("createHostPlugins", () => {
  it("applies a list only while the connection it was asked on is the current one", async () => {
    const fake = fakeHost({ hold: true });
    const { client } = createClient(fake.host);
    const { notify } = createNotify(client);
    const { plugins } = createHostPlugins(client, notify);
    const asked = () => fake.held.filter((held) => held.call === "plugins");
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    // A new connection lists them again, and says what changed since; the old connection's list then arrives late.
    fake.setStatus({ state: "reconnecting" });
    fake.setStatus({ state: "connected", generation: 2 });
    expect(asked()).toHaveLength(2);
    fake.emit({ type: "plugins-changed", plugins: [plugin("agent"), plugin("tools")] });
    asked()[0]!.answer([plugin("agent")]);
    await settled();
    expect(plugins.list().map((status) => status.id)).toEqual(["agent", "tools"]);
    // The current connection's list applies, as the newest word on it.
    asked()[1]!.answer([plugin("agent"), plugin("tools"), plugin("mcp")]);
    await vi.waitFor(() => expect(plugins.list().map((status) => status.id)).toEqual(["agent", "tools", "mcp"]));
  });

  it("lists the host's plugins, kept current, with what the host provides itself, and writes a change where its row is set", async () => {
    const fake = fakeHost();
    fake.setPlugins([plugin("agent")]);
    const { client } = createClient(fake.host);
    const { notify } = createNotify(client);
    const { plugins, dispose } = createHostPlugins(client, notify);
    await vi.waitFor(() => expect(plugins.list().map((status) => status.id)).toEqual(["agent"]));
    await vi.waitFor(() => expect(plugins.runtime()).toEqual(["lemma/Paths"]));
    fake.emit({ type: "plugins-changed", plugins: [plugin("agent"), plugin("tools")] });
    expect(plugins.list().map((status) => status.id)).toEqual(["agent", "tools"]);
    await plugins.setEnabled(plugin("tools", { scope: "project" }), false);
    await plugins.setEnabled(plugin("agent"), false);
    await plugins.setConfig(plugin("agent", { configScope: "project" }), { maxSteps: 3 });
    expect(fake.calls.filter(([call]) => call === "configure")).toEqual([
      ["configure", { tools: { enabled: false } }, { scope: "project" }],
      ["configure", { agent: { enabled: false } }, undefined],
      ["configure", { agent: { values: { maxSteps: 3 } } }, { scope: "project" }],
    ]);
    dispose();
  });
});
