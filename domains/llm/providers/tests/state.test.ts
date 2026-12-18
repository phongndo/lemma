import { describe, expect, it } from "vitest";
import type { ProviderInfo, SignIn } from "@lemma/llm";
import {
  answerSettled,
  cancelled,
  editing,
  ended,
  heard,
  hiddenOwn,
  idle,
  offered,
  pruneDeadlines,
  pruneDropped,
  quietKeyLost,
  shownOwn,
  submitted,
  typed,
} from "../src/state.ts";
import type { Connect } from "../src/state.ts";

const ollama: ProviderInfo = { id: "ollama", name: "Ollama", configured: false, custom: true, auth: [{ type: "api_key", name: "API key", interactive: true }] };
const signIn = (patch: Partial<SignIn> & Pick<SignIn, "step">): SignIn => ({ provider: "ollama", method: "api_key", seq: 1, startedAt: 10, ...patch });
const key = (seq: number, problem?: string) =>
  signIn({ seq, step: problem === undefined ? { type: "key", label: "Key" } : { type: "key", label: "Key", problem } });

describe("this page's login", () => {
  it("shows its dialog while it starts and runs, and moves to Running once the host lists it", () => {
    const starting: Connect = { _tag: "Starting", seq: 1, provider: ollama, method: "API key" };
    expect(shownOwn(starting)).toEqual({ provider: ollama, method: "API key" });
    expect(heard(starting, []).connect).toBe(starting);
    const running = heard(starting, [key(1)]).connect;
    expect(running).toEqual({ _tag: "Running", seq: 1, provider: ollama, method: "API key", startedAt: 10 });
    expect(shownOwn(running)).toEqual({ provider: ollama, method: "API key" });
    expect(heard(running, [key(2)]).connect).toBe(running);
  });

  it("answers a quiet key's step once, with no dialog, and then holds no key", () => {
    const quiet: Connect = { _tag: "QuietKey", seq: 1, provider: ollama, key: "sk-typed" };
    expect(shownOwn(quiet)).toBeUndefined();
    expect(hiddenOwn(quiet)).toBe("ollama");
    expect(heard(quiet, [signIn({ step: { type: "working", message: "Starting" } })]).connect).toBe(quiet);
    const sent = heard(quiet, [key(1)]);
    expect(sent.answer).toEqual({ signIn: key(1), value: "sk-typed" });
    expect(sent.connect).toEqual({ _tag: "Checking", seq: 1, provider: ollama, step: 1 });
    expect(JSON.stringify(sent.connect)).not.toContain("sk-typed");
    // The same step listed again while the host checks the key: nothing more is sent.
    expect(heard(sent.connect, [key(1)])).toEqual({ connect: sent.connect });
    expect(hiddenOwn(sent.connect)).toBe("ollama");
  });

  it("shows the dialog once a quiet sign-in asks the person anything", () => {
    const checking: Connect = { _tag: "Checking", seq: 1, provider: ollama, step: 1 };
    expect(heard(checking, [signIn({ seq: 2, step: { type: "working", message: "Checking" } })]).connect).toBe(checking);
    const refused = heard(checking, [key(3, "Unauthorized")]);
    expect(refused).toEqual({ connect: { _tag: "Running", seq: 1, provider: ollama, method: undefined, startedAt: 10 } });
    const quiet: Connect = { _tag: "QuietKey", seq: 1, provider: ollama, key: "sk-typed" };
    const browser = heard(quiet, [signIn({ step: { type: "browser", url: "https://example.com" } })]);
    expect(browser.answer).toBeUndefined();
    expect(browser.connect._tag).toBe("Running");
  });

  it("shows the dialog when the quiet key did not reach the host", () => {
    const checking: Connect = { _tag: "Checking", seq: 2, provider: ollama, step: 1 };
    expect(quietKeyLost(checking, 2, 10)).toEqual({ _tag: "Running", seq: 2, provider: ollama, method: undefined, startedAt: 10 });
    expect(quietKeyLost(checking, 1, 10)).toBe(checking);
    expect(quietKeyLost(idle, 2, 10)).toBe(idle);
  });

  it("hides its dialog as it is cancelled, until its call ends", () => {
    const running: Connect = { _tag: "Running", seq: 4, provider: ollama, method: undefined, startedAt: 10 };
    expect(cancelled(running, "openai")).toBe(running);
    const cancelling = cancelled(running, "ollama");
    expect(cancelling).toEqual({ _tag: "Cancelling", seq: 4, provider: ollama });
    expect(shownOwn(cancelling)).toBeUndefined();
    expect(hiddenOwn(cancelling)).toBe("ollama");
    expect(heard(cancelling, [key(2)]).connect).toBe(cancelling);
    expect(cancelled(idle, "ollama")).toBe(idle);
  });

  it("goes back to Idle only as its own call ends, its key with it", () => {
    const quiet: Connect = { _tag: "QuietKey", seq: 7, provider: ollama, key: "sk-typed" };
    expect(ended(quiet, 6)).toBe(quiet);
    expect(ended(quiet, 7)).toBe(idle);
    expect(ended(idle, 7)).toBe(idle);
  });
});

describe("the sign-ins this page closed", () => {
  it("are kept while the host runs them, and go once it ends or drops them", () => {
    const dropped = new Map([
      ["ollama", 10],
      ["openai", 20],
    ]);
    const openai = signIn({ provider: "openai", startedAt: 20, step: { type: "working", message: "" } });
    expect(pruneDropped(dropped, [key(1), openai])).toBe(dropped);
    expect([...pruneDropped(dropped, [openai])]).toEqual([["openai", 20]]);
    expect([...pruneDropped(dropped, [key(1), { ...openai, ended: { outcome: "cancelled" } }])]).toEqual([["ollama", 10]]);
    // A later sign-in to the same provider is another one.
    expect(pruneDropped(dropped, [{ ...key(1), startedAt: 11 }]).size).toBe(0);
  });
});

describe("a device code's deadline", () => {
  it("is kept while a running sign-in shows its code", () => {
    const deadlines = new Map<string, number | undefined>([
      ["ABCD", 1_000],
      ["EFGH", undefined],
    ]);
    const code = (code: string, ended = false) =>
      signIn({ step: { type: "code", code, url: "https://example.com/device" }, ...(ended ? { ended: { outcome: "cancelled" } } : {}) });
    expect(pruneDeadlines(deadlines, [code("ABCD"), code("EFGH")])).toBe(deadlines);
    expect([...pruneDeadlines(deadlines, [code("ABCD"), code("EFGH", true)]).keys()]).toEqual(["ABCD"]);
    expect(pruneDeadlines(deadlines, []).size).toBe(0);
  });
});

describe("the sign-ins a notice offers", () => {
  const away = { dropped: new Map(), setAside: new Map(), shown: undefined, hidden: undefined };
  const code = signIn({ provider: "copilot", step: { type: "code", code: "ABCD", url: "https://example.com" } });

  it("are those that run and wait on the person", () => {
    expect(offered([code, key(1)], away)).toEqual([code, key(1)]);
    expect(offered([{ ...code, ended: { outcome: "cancelled" } }], away)).toEqual([]);
    expect(offered([signIn({ step: { type: "working", message: "Checking" } })], away)).toEqual([]);
  });

  it("leave out the one the dialog shows, and the one this page keeps out of it", () => {
    expect(offered([code, key(1)], { ...away, shown: "copilot" })).toEqual([key(1)]);
    expect(offered([code, key(1)], { ...away, hidden: "ollama" })).toEqual([code]);
  });

  it("leave out one cancelled or set aside here, but not a later one to its provider", () => {
    expect(offered([code], { ...away, dropped: new Map([["copilot", 10]]) })).toEqual([]);
    expect(offered([code], { ...away, setAside: new Map([["copilot", 10]]) })).toEqual([]);
    expect(offered([code], { ...away, setAside: new Map([["copilot", 9]]) })).toEqual([code]);
  });
});

describe("a sign-in field's answer", () => {
  it("is sent once, and again only when it did not reach the host", () => {
    const typing = typed(editing(), "sk-new");
    expect(typing).toEqual({ _tag: "Editing", value: "sk-new" });
    const sending = submitted(typing);
    expect(sending).toEqual({ _tag: "Sending", value: "sk-new" });
    expect(submitted(sending)).toBe(sending);
    expect(typed(sending, "other")).toBe(sending);
    const taken = answerSettled(sending, true);
    expect(taken).toEqual({ _tag: "Sent", value: "sk-new" });
    expect(submitted(taken)).toBe(taken);
    expect(answerSettled(sending, false)).toEqual({ _tag: "Editing", value: "sk-new" });
    expect(answerSettled(typing, true)).toBe(typing);
  });
});
