import { batch, get, peek, set, state } from "@lemma/web/reactive";
import type { Host } from "@lemma/client";
import { errorMessage, isHostError } from "@lemma/contracts";
import type { InteractionAnswer, InteractionRequest } from "@lemma/contracts";
import type { ClientService, InteractionsService, NotifyService } from "@lemma/web";
import { accepted, asked, closed, closedWhile, holds, idle, listed, listing, refused, replyFor, sending, stateOf } from "./questions.ts";
import type { Question, Reply, Sync } from "./questions.ts";

/**
 * The runtime's `Interactions`: the questions the host is waiting on. Plugins
 * answer them, each the ones it claims (the question dialog takes the rest),
 * so the host's `Interaction` calls are this service's alone. A question stays
 * while a reply to it is on its way (`questions.ts`), so a refused one is
 * still there to answer again.
 */
export function createInteractions(
  host: Host,
  client: ClientService,
  notify: NotifyService,
): { readonly interactions: InteractionsService; readonly dispose: () => void } {
  const questions = state<readonly Question[]>([]);
  const update = (next: (all: readonly Question[]) => readonly Question[]) => set(questions, next);
  const claims = state<readonly ((request: InteractionRequest) => boolean)[]>([]);
  const setClaims = (next: (all: readonly ((request: InteractionRequest) => boolean)[]) => readonly ((request: InteractionRequest) => boolean)[]) =>
    set(claims, next);
  /** A listing has applied: what was asked before the page loaded is among the questions. */
  const loaded = state(false);
  /** Reading the questions on a connection: not an atom, as no view reads it. */
  let sync: Sync = idle;
  let tickets = 0;
  const close = (id: string) => {
    sync = closedWhile(sync, id);
    update((all) => closed(all, id));
  };
  /** The requests, the same array while they are: a question changing case leaves `open()`'s readers alone. */
  let requests: readonly InteractionRequest[] = [];
  const open = () => {
    const now = get(questions).map((question) => question.request);
    if (now.length !== requests.length || now.some((request, index) => request !== requests[index])) requests = now;
    return requests;
  };
  const stops = [
    client.onEvent((event) => {
      if (event.type === "interaction") update((all) => asked(all, event.request));
      else if (event.type === "interaction-closed") close(event.id);
    }),
    // The host sends the questions still open as a subscription begins; each connection also reads them, merged by id.
    client.onConnect(() => {
      const ticket = ++tickets;
      sync = listing(ticket);
      void host.interaction.list().then(
        (requests) => {
          // A listing asked for before a newer one, or before the connection dropped, says nothing of this one.
          const since = replyFor(sync, ticket);
          if (since === undefined) return;
          sync = idle;
          // With the questions, so a reader never sees it loaded without those asked before the page.
          batch(() => {
            update((all) => listed(all, requests, since));
            set(loaded, true);
          });
        },
        (error) => notify.report(error, "Sync failed"),
      );
    }),
    // Questions may close while no connection can report it; the next subscription replays the ones still open.
    host.onStatus((status) => {
      if (status.state !== "reconnecting") return;
      sync = idle;
      set(questions, []);
    }),
  ];
  let calls = 0;
  /** Sends `reply`, tracking it on a question this page shows; a reply to one it does not know is sent as it is. */
  const send = (id: string, reply: Reply, call: () => Promise<void>) => {
    const known = peek(questions).some((question) => question.request.id === id);
    if (!known) return void call().catch((error: unknown) => notify.report(error));
    const seq = ++calls;
    update((all) => sending(all, id, reply, seq));
    // A reply on its way already: this one is not sent.
    if (!holds(peek(questions), id, seq)) return;
    call().then(
      () => update((all) => accepted(all, id, seq)),
      (error: unknown) => {
        notify.report(error);
        const gone = isHostError(error, "NotFound");
        update((all) => refused(all, id, seq, errorMessage(error), gone));
      },
    );
  };
  return {
    interactions: {
      open,
      loaded: () => get(loaded),
      state: (id: string) => stateOf(get(questions).find((question) => question.request.id === id)),
      answer: (id: string, answer: InteractionAnswer) => send(id, { _tag: "Answer", answer }, () => host.interaction.answer(id, answer)),
      dismiss: (id: string) => send(id, { _tag: "Dismiss" }, () => host.interaction.dismiss(id)),
      claim: (which: (request: InteractionRequest) => boolean = () => true) => {
        // A fresh function per claim, so releasing removes this one only.
        const claim = (request: InteractionRequest) => which(request);
        setClaims((all) => [...all, claim]);
        return () => setClaims((all) => all.filter((other) => other !== claim));
      },
      claimed: (request: InteractionRequest) => get(claims).some((claim) => claim(request)),
    },
    dispose: () => {
      for (const stop of stops) stop();
    },
  };
}
