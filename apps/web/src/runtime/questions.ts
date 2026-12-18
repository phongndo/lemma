import type { InteractionAnswer, InteractionRequest } from "@lemma/contracts";
import type { QuestionState } from "@lemma/web";

/*
 * The questions the host waits on, as this page knows them, and the moves between their cases. Each is pure, so the
 * runtime's `Interactions` only applies them; a test checks them without a page.
 */

/**
 * A question the host waits on. `Answering` and `Dismissing` carry the `seq` of the call on its way: its reply applies
 * only while the question still holds that `seq`, so a reply from before a reconnect leaves the question read again
 * alone.
 */
export type Question =
  | { readonly _tag: "Open"; readonly request: InteractionRequest }
  | { readonly _tag: "Answering"; readonly request: InteractionRequest; readonly answer: InteractionAnswer; readonly seq: number }
  | { readonly _tag: "Dismissing"; readonly request: InteractionRequest; readonly seq: number }
  | { readonly _tag: "Failed"; readonly request: InteractionRequest; readonly error: string };

/** What a view sees of a question: its case, without the call's `seq`. */
export const stateOf = (question: Question | undefined): QuestionState => {
  if (question === undefined) return { _tag: "Open" };
  switch (question._tag) {
    case "Open":
      return { _tag: "Open" };
    case "Answering":
      return { _tag: "Answering", answer: question.answer };
    case "Dismissing":
      return { _tag: "Dismissing" };
    case "Failed":
      return { _tag: "Failed", error: question.error };
  }
};

const without = (all: readonly Question[], id: string) => all.filter((question) => question.request.id !== id);

/** Asked (an `interaction` event): a new question goes last; one known already keeps its place and its case. */
export const asked = (all: readonly Question[], request: InteractionRequest): readonly Question[] =>
  all.some((question) => question.request.id === request.id)
    ? all.map((question) => (question.request.id === request.id ? { ...question, request } : question))
    : [...all, { _tag: "Open", request }];

/** Closed by the host (`interaction-closed`): answered, here or elsewhere, dismissed, or withdrawn. */
export const closed = without;

/** The questions a listing found, before those known: each one new, and not closed while the listing was on its way. */
export const listed = (all: readonly Question[], requests: readonly InteractionRequest[], closedSince: ReadonlySet<string>): readonly Question[] => [
  ...requests
    .filter((request) => !closedSince.has(request.id) && !all.some((known) => known.request.id === request.id))
    .map((request): Question => ({ _tag: "Open", request })),
  ...all,
];

/** What is sent for a question: an answer, or a dismissal. */
export type Reply = { readonly _tag: "Answer"; readonly answer: InteractionAnswer } | { readonly _tag: "Dismiss" };

/** Sending `reply` as call `seq`: only an `Open` or `Failed` question takes one; one on its way already stays as it is. */
export const sending = (all: readonly Question[], id: string, reply: Reply, seq: number): readonly Question[] =>
  all.map((question) => {
    if (question.request.id !== id) return question;
    switch (question._tag) {
      case "Open":
      case "Failed":
        return reply._tag === "Answer"
          ? { _tag: "Answering", request: question.request, answer: reply.answer, seq }
          : { _tag: "Dismissing", request: question.request, seq };
      case "Answering":
      case "Dismissing":
        return question;
    }
  });

/** The question `id` holds call `seq`: its reply is the one it waits for. */
export const holds = (all: readonly Question[], id: string, seq: number): boolean =>
  all.some((question) => question.request.id === id && (question._tag === "Answering" || question._tag === "Dismissing") && question.seq === seq);

/** The host took call `seq`'s answer or dismissal: the question is no longer waited on. */
export const accepted = (all: readonly Question[], id: string, seq: number): readonly Question[] => (holds(all, id, seq) ? without(all, id) : all);

/**
 * The host refused call `seq`. A question it no longer has (`gone`: answered elsewhere, or withdrawn) leaves; any other
 * is `Failed`, to answer again.
 */
export const refused = (all: readonly Question[], id: string, seq: number, error: string, gone: boolean): readonly Question[] => {
  if (!holds(all, id, seq)) return all;
  if (gone) return without(all, id);
  return all.map((question) => (question.request.id === id ? { _tag: "Failed", request: question.request, error } : question));
};

/**
 * Reading the questions on a connection: `Listing` while a listing is on its way, with its `ticket` and the ids closed
 * since it was asked for, which its reply cannot bring back. Only the latest listing's reply applies.
 */
export type Sync = { readonly _tag: "Idle" } | { readonly _tag: "Listing"; readonly ticket: number; readonly closed: ReadonlySet<string> };

export const idle: Sync = { _tag: "Idle" };

/** Starts listing as `ticket`: an earlier listing's reply is then dropped. */
export const listing = (ticket: number): Sync => ({ _tag: "Listing", ticket, closed: new Set() });

/** A question closed: one listing on its way must not bring it back. */
export const closedWhile = (sync: Sync, id: string): Sync => {
  switch (sync._tag) {
    case "Idle":
      return sync;
    case "Listing":
      return { ...sync, closed: new Set([...sync.closed, id]) };
  }
};

/** The ids listing `ticket`'s reply must leave out, or undefined when that listing is no longer the one on its way. */
export const replyFor = (sync: Sync, ticket: number): ReadonlySet<string> | undefined => {
  switch (sync._tag) {
    case "Idle":
      return undefined;
    case "Listing":
      return sync.ticket === ticket ? sync.closed : undefined;
  }
};
