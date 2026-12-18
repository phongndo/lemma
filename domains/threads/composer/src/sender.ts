import type { PromptContent, TurnOptions } from "@lemma/agent";
import { returned, unsent } from "./drafts.ts";
import type { Drafts, Prompt } from "./drafts.ts";
import { holdsThread, homeOf, placedInto, prepared, sendIn, settled, started, Target, waitFor } from "./sends.ts";
import type { Outgoing, Send, SendRequest, Sends } from "./sends.ts";

export type { Outgoing, Send, SendRequest, Sends, WhenBusy } from "./sends.ts";

/** Why a draft changed under the box: a prompt went out of it, or a refused one came back to it. */
export type Rewrite = "sent" | "refused";

/** What the sender works on: the drafts, the sends under way, and the host it sends to, as plain functions. */
export interface SenderHost {
  readonly drafts: Drafts;
  readonly sends: () => Sends;
  readonly setSends: (sends: Sends) => void;
  readonly connected: () => boolean;
  readonly newRequestId: () => string;
  /** What goes with a prompt to `target` (the model, each plugin's choice), as chosen now. */
  readonly turn: (target: Target) => TurnOptions | undefined;
  /** A new chat's directory (`Workspace.newChatDir`): a worktree named from the prompt, or none. */
  readonly prepare: (prompt: Outgoing) => Promise<string | undefined>;
  /**
   * Places it (`Threads.send`): true once the host took it, false (or a throw) when it was refused. `into` is told the
   * thread it goes to, once known.
   */
  readonly place: (send: Send, content: PromptContent, cwd: string | undefined, into: (sessionId: string) => void) => Promise<boolean>;
  /** Says why placing it threw. */
  readonly report: (error: unknown) => void;
  /** The draft `key` changed under the box: a composer showing it shows it again. */
  readonly rewrote: (key: string, why: Rewrite) => void;
}

/** The content a prompt sends: its text, unless only whitespace, then its images. */
export const promptContent = (prompt: Prompt): PromptContent => [
  ...(prompt.text.trim() === "" ? [] : [{ type: "text" as const, text: prompt.text }]),
  ...prompt.images,
];

/**
 * Sends drafts, one prompt at a time in each, whichever composer shows them, or none. A prompt goes out of its draft:
 * what is typed there meanwhile is the next prompt, never this one. Until the host takes it, it is a send under way
 * (`Sends`), to the target fixed when it was sent. Refused, it returns to the thread it went to (`homeOf`), ahead of
 * what was written there since (`returned`). A send asked for while one goes out in the same thread waits for it, and
 * goes once it is taken, if its draft holds the same still.
 */
export function createSender(host: SenderHost) {
  /** Connected, with nothing going out in the draft `key`, and something to send (`prompt`, what its box holds). */
  const canSend = (key: string, prompt: Prompt): boolean => host.connected() && sendIn(host.sends(), key) === undefined && unsent(prompt);
  const send = async (request: SendRequest): Promise<void> => {
    const { key, target, whenBusy } = request;
    const draft = host.drafts.get(key);
    if (!host.connected() || draft === undefined || !unsent(draft)) return;
    if (sendIn(host.sends(), key) !== undefined) {
      host.setSends(waitFor(host.sends(), { ...request, prompt: { text: draft.text, images: draft.images } }));
      return;
    }
    const prompt: Outgoing = { text: draft.text, images: draft.images, requestId: draft.requestId ?? host.newRequestId() };
    const going = { key, target, prompt, whenBusy, turn: host.turn(target) };
    host.setSends(started(host.sends(), going, request.prepare));
    host.drafts.set(key, undefined);
    host.rewrote(key, "sent");
    let ok = false;
    try {
      const cwd = request.prepare ? await host.prepare(prompt) : undefined;
      host.setSends(prepared(host.sends(), prompt.requestId));
      const placing = sendIn(host.sends(), key) ?? { ...going, _tag: "Placing" as const };
      ok = await host.place(placing, promptContent(prompt), cwd, (sessionId) => host.setSends(placedInto(host.sends(), prompt.requestId, sessionId)));
    } catch (error) {
      host.report(error);
    }
    const done = settled(host.sends(), prompt.requestId);
    host.setSends(done.sends);
    const sent = done.send ?? { ...going, _tag: "Placing" as const };
    if (!ok) {
      const home = homeOf(sent);
      host.drafts.set(home, returned(prompt, host.drafts.get(home)));
      host.rewrote(home, "refused");
      return;
    }
    const next = sent.waiting;
    if (next === undefined) return;
    const now = host.drafts.get(next.key);
    if (now === undefined || now.text !== next.prompt.text || now.images !== next.prompt.images) return;
    // It follows the prompt it waited for, into the same thread, unless either went to a new one in the background.
    const home = homeOf(sent);
    const follows = next.target._tag !== "Background" && sent.target._tag !== "Background" && home !== "";
    void send(follows ? { key: next.key, target: Target.Thread(home), whenBusy: next.whenBusy, prepare: false } : next);
  };
  return {
    canSend,
    send,
    /** Whether a send under way keeps the thread `sessionId` (`ThreadHolds`): a blank one stays while its first prompt goes. */
    holds: (sessionId: string) => holdsThread(host.sends(), sessionId),
    /** Whether a send is under way in the draft `key`. */
    sending: (key: string) => sendIn(host.sends(), key) !== undefined,
  };
}
