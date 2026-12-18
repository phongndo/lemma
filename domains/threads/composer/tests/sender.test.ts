import { describe, expect, test, vi } from "vitest";
import type { PromptContent } from "@lemma/agent";
import { keepDraft, unsent } from "../src/drafts.ts";
import type { Draft, Drafts, Prompt } from "../src/drafts.ts";
import { createSender, promptContent } from "../src/sender.ts";
import type { Rewrite, Send, Sends } from "../src/sender.ts";
import { noSends, Target } from "../src/sends.ts";

const image = { type: "image", data: "aGk=", mimeType: "image/png" } as const;

interface Placed {
  readonly send: Send;
  readonly content: PromptContent;
  readonly cwd: string | undefined;
  /** Tells the sender the thread it goes to, as `Threads.send` does once it knows. */
  readonly into: (sessionId: string) => void;
  /** Answers the placing: taken (`true`), refused (`false`), or failed (an Error). */
  readonly answer: (result: boolean | Error) => void;
}

/** A promise the test settles. */
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => ((resolve = done), (reject = fail)));
  return { promise, resolve, reject };
};

/**
 * Drafts and a host as plain state: `type` writes a thread's draft as its composer keeps it, and each placing (and each
 * new chat's directory) waits for the test to answer it.
 */
const harness = () => {
  const state = { connected: true, ids: 0, sends: noSends as Sends };
  // As `Threads` keeps them: one with nothing written is none.
  const kept = new Map<string, Draft>();
  const drafts: Drafts = {
    get: (key) => kept.get(key),
    set: (key, draft) => void (draft === undefined || !unsent(draft) ? kept.delete(key) : kept.set(key, draft)),
  };
  const placed: Placed[] = [];
  const dirs: { readonly text: string; readonly resolve: (dir: string | undefined) => void; readonly reject: (error: unknown) => void }[] = [];
  const reported: unknown[] = [];
  const rewrites: (readonly [string, Rewrite])[] = [];
  const sender = createSender({
    drafts,
    sends: () => state.sends,
    setSends: (sends) => void (state.sends = sends),
    connected: () => state.connected,
    newRequestId: () => `r${++state.ids}`,
    turn: (target) => ({ model: target._tag }),
    prepare: (prompt) => {
      const dir = deferred<string | undefined>();
      dirs.push({ text: prompt.text, resolve: dir.resolve, reject: dir.reject });
      return dir.promise;
    },
    place: (send, content, cwd, into) => {
      const answer = deferred<boolean>();
      placed.push({ send, content, cwd, into, answer: (result) => (result instanceof Error ? answer.reject(result) : answer.resolve(result)) });
      return answer.promise;
    },
    report: (error) => void reported.push(error),
    rewrote: (key, why) => void rewrites.push([key, why]),
  });
  const type = (key: string, text: string, images: Prompt["images"] = []) => keepDraft(drafts, key, { text, images }, false);
  /** Sends `key`'s draft to the thread itself. */
  const send = (key: string, whenBusy: "steer" | "follow-up" = "steer") => sender.send({ key, target: Target.Thread(key), whenBusy, prepare: false });
  return { state, drafts, placed, dirs, reported, rewrites, sender, type, send };
};

describe("promptContent", () => {
  test("is the text, unless only whitespace, then the images", () => {
    expect(promptContent({ text: "hi", images: [image] })).toEqual([{ type: "text", text: "hi" }, image]);
    expect(promptContent({ text: "  ", images: [image] })).toEqual([image]);
  });
});

describe("createSender", () => {
  test("sends a draft, which leaves it while it goes out, under way in its thread until taken", async () => {
    const h = harness();
    h.type("t1", "fix the test");
    const sending = h.send("t1");
    expect(h.placed.map((p) => [p.send.prompt, p.send.target, p.send.turn, p.content, p.send.whenBusy])).toEqual([
      [{ text: "fix the test", images: [], requestId: "r1" }, Target.Thread("t1"), { model: "Thread" }, [{ type: "text", text: "fix the test" }], "steer"],
    ]);
    expect(h.drafts.get("t1")).toBeUndefined();
    expect(h.rewrites).toEqual([["t1", "sent"]]);
    expect(h.sender.sending("t1")).toBe(true);
    expect(h.sender.holds("t1")).toBe(true);
    h.type("t1", "next one");
    expect(h.sender.canSend("t1", { text: "next one", images: [] })).toBe(false);
    h.placed[0]!.answer(true);
    await sending;
    expect(h.sender.sending("t1")).toBe(false);
    expect(h.sender.holds("t1")).toBe(false);
    expect(h.drafts.get("t1")?.text).toBe("next one");
    expect(h.sender.canSend("t1", { text: "next one", images: [] })).toBe(true);
  });

  test("sends in one thread leave another's alone", async () => {
    const h = harness();
    h.type("a", "in a");
    void h.send("a");
    h.type("b", "in b");
    expect(h.sender.canSend("b", { text: "in b", images: [] })).toBe(true);
    void h.send("b");
    expect(h.placed.map((p) => p.send.prompt.text)).toEqual(["in a", "in b"]);
    h.placed[1]!.answer(false);
    await vi.waitFor(() => expect(h.drafts.get("b")?.text).toBe("in b"));
    expect(h.sender.sending("a")).toBe(true);
  });

  test("sends nothing when disconnected or with nothing written", async () => {
    const h = harness();
    h.type("t1", "  ");
    expect(h.sender.canSend("t1", { text: "  ", images: [] })).toBe(false);
    await h.send("t1");
    h.type("t1", "hi");
    h.state.connected = false;
    expect(h.sender.canSend("t1", { text: "hi", images: [] })).toBe(false);
    await h.send("t1");
    expect(h.placed).toEqual([]);
  });

  test("refused, it comes back unchanged with its request id, so sending it again places it once", async () => {
    const h = harness();
    h.type("t1", "fix it", [image]);
    const first = h.send("t1");
    h.placed[0]!.answer(false);
    await first;
    expect(h.drafts.get("t1")).toEqual({ text: "fix it", images: [image], requestId: "r1" });
    expect(h.rewrites).toEqual([
      ["t1", "sent"],
      ["t1", "refused"],
    ]);
    const again = h.send("t1", "follow-up");
    expect(h.placed[1]!.send.prompt.requestId).toBe("r1");
    h.placed[1]!.answer(true);
    await again;
  });

  test("refused, it goes ahead of what was written since, as a new prompt", async () => {
    const h = harness();
    h.type("t1", "fix it");
    const sending = h.send("t1");
    h.type("t1", "and the docs");
    h.placed[0]!.answer(false);
    await sending;
    expect(h.drafts.get("t1")).toEqual({ text: "fix it\n\nand the docs", images: [] });
  });

  test("a placing that throws is reported, and the prompt comes back", async () => {
    const h = harness();
    h.type("t1", "fix it");
    const sending = h.send("t1");
    const error = new Error("no session");
    h.placed[0]!.answer(error);
    await sending;
    expect(h.reported).toEqual([error]);
    expect(h.drafts.get("t1")).toEqual({ text: "fix it", images: [], requestId: "r1" });
  });

  test("a blank thread's first prompt waits for its directory, kept, and goes to the target it was sent to", async () => {
    const h = harness();
    h.type("A", "start here");
    const sending = h.sender.send({ key: "A", target: Target.NewThread("A"), whenBusy: "steer", prepare: true });
    expect(h.dirs.map((dir) => dir.text)).toEqual(["start here"]);
    expect(h.state.sends.get("A")?._tag).toBe("Preparing");
    expect(h.sender.holds("A")).toBe(true);
    expect(h.placed).toEqual([]);
    h.dirs[0]!.resolve("/wt");
    await vi.waitFor(() => expect(h.state.sends.get("A")?._tag).toBe("Placing"));
    expect(h.placed.map((p) => [p.send.target, p.cwd, p.send.turn])).toEqual([[Target.NewThread("A"), "/wt", { model: "NewThread" }]]);
    h.placed[0]!.answer(true);
    await sending;
    expect(h.sender.holds("A")).toBe(false);
  });

  test("a directory that cannot be made is reported, and the prompt comes back", async () => {
    const h = harness();
    h.type("A", "start here");
    const sending = h.sender.send({ key: "A", target: Target.NewThread("A"), whenBusy: "steer", prepare: true });
    const error = new Error("git refused");
    h.dirs[0]!.reject(error);
    await sending;
    expect(h.placed).toEqual([]);
    expect(h.reported).toEqual([error]);
    expect(h.drafts.get("A")?.text).toBe("start here");
  });

  test("a new thread's prompt, refused, returns to the thread made for it; with none said, to the new-thread page", async () => {
    const h = harness();
    h.type("", "start");
    const made = h.sender.send({ key: "", target: Target.NewThread(""), whenBusy: "steer", prepare: false });
    h.placed[0]!.into("N");
    // Going into N, it is N's send under way too.
    expect(h.sender.sending("N")).toBe(true);
    expect(h.sender.holds("N")).toBe(true);
    h.placed[0]!.answer(false);
    await made;
    expect(h.drafts.get("N")).toEqual({ text: "start", images: [], requestId: "r1" });
    expect(h.drafts.get("")).toBeUndefined();
    expect(h.rewrites.at(-1)).toEqual(["N", "refused"]);

    h.type("", "again");
    const unsaid = h.sender.send({ key: "", target: Target.NewThread(""), whenBusy: "steer", prepare: false });
    h.placed[1]!.answer(false);
    await unsaid;
    expect(h.drafts.get("")?.text).toBe("again");
  });

  test("one sent in the background, refused, returns to the thread it was sent from", async () => {
    const h = harness();
    h.type("t1", "look into the flake");
    const sending = h.sender.send({ key: "t1", target: Target.Background("t1"), whenBusy: "steer", prepare: false });
    h.placed[0]!.into("bg");
    h.placed[0]!.answer(false);
    await sending;
    expect(h.drafts.get("t1")?.text).toBe("look into the flake");
    expect(h.drafts.get("bg")).toBeUndefined();
  });

  test("a send asked for while one goes out follows it into its thread once taken, if the draft holds the same still", async () => {
    const h = harness();
    h.type("", "one");
    const first = h.sender.send({ key: "", target: Target.NewThread(""), whenBusy: "steer", prepare: false });
    h.placed[0]!.into("N");
    h.type("N", "two");
    await h.sender.send({ key: "N", target: Target.NewThread("N"), whenBusy: "follow-up", prepare: true });
    expect(h.placed).toHaveLength(1);
    h.placed[0]!.answer(true);
    await first;
    expect(h.placed.map((p) => [p.send.prompt.text, p.send.target, p.send.whenBusy])).toEqual([
      ["one", Target.NewThread(""), "steer"],
      ["two", Target.Thread("N"), "follow-up"],
    ]);
    expect(h.dirs).toEqual([]);
    expect(h.placed[1]!.send.prompt.requestId).toBe("r2");
  });

  test("the waiting send is dropped when its draft changed since, or the first was refused", async () => {
    const changed = harness();
    changed.type("t1", "one");
    const first = changed.send("t1");
    changed.type("t1", "two");
    await changed.send("t1");
    changed.type("t1", "two, edited");
    changed.placed[0]!.answer(true);
    await first;
    expect(changed.placed).toHaveLength(1);

    const refused = harness();
    refused.type("t1", "one");
    const sending = refused.send("t1");
    refused.type("t1", "two");
    await refused.send("t1");
    refused.placed[0]!.answer(false);
    await sending;
    expect(refused.placed).toHaveLength(1);
    expect(refused.drafts.get("t1")?.text).toBe("one\n\ntwo");
  });

  test("a send asked for while one goes out, with nothing written, waits for nothing", async () => {
    const h = harness();
    h.type("t1", "one");
    const first = h.send("t1");
    await h.send("t1");
    h.placed[0]!.answer(true);
    await first;
    expect(h.placed).toHaveLength(1);
  });
});
