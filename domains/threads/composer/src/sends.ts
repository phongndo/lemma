import type { TurnOptions } from "@lemma/agent";
import type { Draft, Prompt } from "./drafts.ts";

/** What sending does while a turn runs: join it after its current step, or wait to go as the next turn. */
export type WhenBusy = "steer" | "follow-up";

/** A prompt going out: what it held, and the request id that makes sending it again unchanged place it once. */
export type Outgoing = Draft & { readonly requestId: string };

/**
 * Where a prompt goes, fixed when the person sends it: what happens while it goes out (a worktree being made, another
 * thread opened) never changes it.
 */
export type Target =
  /** The thread `id`, which has something in it. */
  | { readonly _tag: "Thread"; readonly id: string }
  /** A blank thread's first prompt: the thread `from` (`""`: the new-thread page with none shown), or one made for it. */
  | { readonly _tag: "NewThread"; readonly from: string }
  /** A new thread in the background, sent from the thread `from` (`""`: none shown), which stays shown. */
  | { readonly _tag: "Background"; readonly from: string };

export const Target = {
  Thread: (id: string): Target => ({ _tag: "Thread", id }),
  NewThread: (from: string): Target => ({ _tag: "NewThread", from }),
  Background: (from: string): Target => ({ _tag: "Background", from }),
};

/** The thread a target names now: `Threads.send`'s `to`. */
export const targetThread = (target: Target): string => (target._tag === "Thread" ? target.id : target.from);

/** A send the person asked for: from the draft `key`, to `target`, which `prepare` says may start in a worktree of its own. */
export interface SendRequest {
  /** The draft it was written in (`""`: the new-thread page with none shown). */
  readonly key: string;
  readonly target: Target;
  readonly whenBusy: WhenBusy;
  /** A blank thread's first prompt, or one sent in the background from one: it asks for a new chat's directory first. */
  readonly prepare: boolean;
}

/** A send asked for while one went out in the same thread: it goes once that one is taken, if its draft holds `prompt` still. */
export interface Waiting extends SendRequest {
  readonly prompt: Prompt;
}

interface Going {
  /** The draft it was written in (`""`: the new-thread page with none shown). */
  readonly key: string;
  readonly target: Target;
  readonly prompt: Outgoing;
  readonly whenBusy: WhenBusy;
  /** What goes with it (`Models.turnOptions`, `TurnOptionSources`), as chosen when it was sent. */
  readonly turn: TurnOptions | undefined;
  readonly waiting?: Waiting | undefined;
}

/**
 * A send under way. `Preparing`: a new chat's directory is being made (`Workspace.newChatDir`, a worktree), before it
 * is placed. `Placing`: `Threads.send` has it, and `into` is the thread it goes to once known.
 */
export type Send = (Going & { readonly _tag: "Preparing" }) | (Going & { readonly _tag: "Placing"; readonly into?: string | undefined });

/** The sends under way, by the draft each was written in: one at a time in each. */
export type Sends = ReadonlyMap<string, Send>;

export const noSends: Sends = new Map();

const byRequest = (sends: Sends, requestId: string): Send | undefined => [...sends.values()].find((send) => send.prompt.requestId === requestId);

const put = (sends: Sends, send: Send): Sends => new Map(sends).set(send.key, send);

/** The send under way in the draft `key`: written there, or going into that thread (a new thread's, once made). */
export const sendIn = (sends: Sends, key: string): Send | undefined =>
  sends.get(key) ?? [...sends.values()].find((send) => send._tag === "Placing" && send.into === key);

/** Whether a send under way keeps the thread `sessionId`: written in it, sent from it, or going into it. */
export const holdsThread = (sends: Sends, sessionId: string): boolean =>
  sessionId !== "" &&
  [...sends.values()].some((send) => send.key === sessionId || targetThread(send.target) === sessionId || (send._tag === "Placing" && send.into === sessionId));

/** A send starts: `Preparing` while a new chat's directory is made (`prepare`), else `Placing`. One already in its draft stays. */
export const started = (sends: Sends, send: Going, prepare: boolean): Sends =>
  sends.has(send.key) ? sends : put(sends, prepare ? { ...send, _tag: "Preparing" } : { ...send, _tag: "Placing" });

/** Its directory is made: `Placing`. Only for the send with `requestId` still preparing. */
export const prepared = (sends: Sends, requestId: string): Sends => {
  const send = byRequest(sends, requestId);
  return send?._tag !== "Preparing" ? sends : put(sends, { ...send, _tag: "Placing" });
};

/** `Threads.send` said which thread it goes to. Only for the send with `requestId` still placing. */
export const placedInto = (sends: Sends, requestId: string, sessionId: string): Sends => {
  const send = byRequest(sends, requestId);
  return send?._tag !== "Placing" ? sends : put(sends, { ...send, into: sessionId });
};

/** A send asked for while `key`'s goes out waits for it; the latest asked for is the one that waits. */
export const waitFor = (sends: Sends, waiting: Waiting): Sends => {
  const send = sendIn(sends, waiting.key);
  return send === undefined ? sends : put(sends, { ...send, waiting });
};

/**
 * Where a refused prompt goes back to: the thread it went to (a new thread's, the one made for it), or for one sent in
 * the background, the thread it was sent from, as the new one is deleted.
 */
export const homeOf = (send: Send): string => {
  if (send.target._tag === "Background") return send.target.from;
  return send._tag === "Placing" && send.into !== undefined ? send.into : send.key;
};

/** The send with `requestId` has settled: it leaves, and is what settled, if it was still under way. */
export const settled = (sends: Sends, requestId: string): { readonly sends: Sends; readonly send: Send | undefined } => {
  const send = byRequest(sends, requestId);
  if (send === undefined) return { sends, send };
  const rest = new Map(sends);
  rest.delete(send.key);
  return { sends: rest, send };
};
