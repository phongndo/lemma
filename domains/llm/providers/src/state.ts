import { asksAnswer } from "@lemma/llm";
import type { ProviderInfo, SignIn } from "@lemma/llm";

/*
 * The Providers page's state with cases, and the moves between them: this page's own login, the sign-ins it closed or
 * set aside before the host ended them, the sign-ins it offers, and a sign-in field's answer. Pure, so tests check each
 * move without a page.
 */

/** The sign-in to `provider` the host runs now, unless it has ended. */
export const live = (signIns: readonly SignIn[], provider: string): SignIn | undefined =>
  signIns.find((signIn) => signIn.provider === provider && signIn.ended === undefined);

/** Whether a sign-in waits on the person: a page to open, a code to enter, or something to answer. */
export const waitsOnPerson = (signIn: SignIn): boolean => asksAnswer(signIn.step) || signIn.step.type === "browser" || signIn.step.type === "code";

/**
 * The login this page started, from the click until `Models.login` ends. Each case holds the `seq` of its call, and only
 * that call's end moves it back to Idle.
 *
 * - Starting: asked of the host, which has not listed its sign-in yet. The connect dialog shows, connecting.
 * - Running: its sign-in listed. The connect dialog shows what it asks.
 * - QuietKey: a new custom provider's, with the key typed with it. This page answers the key step itself, so no
 *   dialog shows. The key is held here only, and goes with this case.
 * - Checking: QuietKey once its key was sent (`step`: the step it answered). No dialog shows while the host checks it.
 * - Cancelling: closed by the person. No dialog shows while the host ends it.
 */
export type Connect =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Starting"; readonly seq: number; readonly provider: ProviderInfo; readonly method: string | undefined }
  | { readonly _tag: "Running"; readonly seq: number; readonly provider: ProviderInfo; readonly method: string | undefined; readonly startedAt: number }
  | { readonly _tag: "QuietKey"; readonly seq: number; readonly provider: ProviderInfo; readonly key: string }
  | { readonly _tag: "Checking"; readonly seq: number; readonly provider: ProviderInfo; readonly step: number }
  | { readonly _tag: "Cancelling"; readonly seq: number; readonly provider: ProviderInfo };

export const idle: Connect = { _tag: "Idle" };

/** What the host's sign-ins move `connect` to, and the answer this page sends for it: a quiet key, once. */
export interface Heard {
  readonly connect: Connect;
  readonly answer?: { readonly signIn: SignIn; readonly value: string };
}

/**
 * Moves `connect` on as the host lists its sign-in. A quiet key answers its key step and is gone. A quiet sign-in that
 * then asks the person anything (the key refused, say) shows its dialog, as one started by hand does.
 */
export const heard = (connect: Connect, signIns: readonly SignIn[]): Heard => {
  switch (connect._tag) {
    case "Idle":
    case "Running":
    case "Cancelling":
      return { connect };
    case "Starting": {
      const signIn = live(signIns, connect.provider.id);
      if (signIn === undefined) return { connect };
      return { connect: { _tag: "Running", seq: connect.seq, provider: connect.provider, method: connect.method, startedAt: signIn.startedAt } };
    }
    case "QuietKey": {
      const signIn = live(signIns, connect.provider.id);
      if (signIn === undefined || !waitsOnPerson(signIn)) return { connect };
      if (signIn.step.type === "key" && signIn.step.problem === undefined)
        return { connect: { _tag: "Checking", seq: connect.seq, provider: connect.provider, step: signIn.seq }, answer: { signIn, value: connect.key } };
      return { connect: { _tag: "Running", seq: connect.seq, provider: connect.provider, method: undefined, startedAt: signIn.startedAt } };
    }
    case "Checking": {
      const signIn = live(signIns, connect.provider.id);
      if (signIn === undefined || signIn.seq <= connect.step || !waitsOnPerson(signIn)) return { connect };
      return { connect: { _tag: "Running", seq: connect.seq, provider: connect.provider, method: undefined, startedAt: signIn.startedAt } };
    }
  }
};

/** The quiet key sent for login `seq` did not reach the host: its dialog shows, and asks the person for one. */
export const quietKeyLost = (connect: Connect, seq: number, startedAt: number): Connect =>
  connect._tag === "Checking" && connect.seq === seq ? { _tag: "Running", seq, provider: connect.provider, method: undefined, startedAt } : connect;

/** Cancels this page's login to `provider`, if it is the one running: its dialog goes at once. */
export const cancelled = (connect: Connect, provider: string): Connect => {
  switch (connect._tag) {
    case "Idle":
    case "Cancelling":
      return connect;
    default:
      return connect.provider.id === provider ? { _tag: "Cancelling", seq: connect.seq, provider: connect.provider } : connect;
  }
};

/** Ends the login whose call held `seq`, whatever it came to: a quiet key not sent by then goes with it. */
export const ended = (connect: Connect, seq: number): Connect => (connect._tag !== "Idle" && connect.seq === seq ? idle : connect);

/** Whom the connect dialog shows this page's login for, with how it connects: while it starts or runs. */
export const shownOwn = (connect: Connect): { readonly provider: ProviderInfo; readonly method?: string } | undefined =>
  connect._tag === "Starting" || connect._tag === "Running"
    ? { provider: connect.provider, ...(connect.method === undefined ? {} : { method: connect.method }) }
    : undefined;

/** The provider whose sign-in this page keeps out of the connect dialog: one it answers itself, or one being cancelled. */
export const hiddenOwn = (connect: Connect): string | undefined =>
  connect._tag === "QuietKey" || connect._tag === "Checking" || connect._tag === "Cancelling" ? connect.provider.id : undefined;

/**
 * Sign-ins this page closed or set aside before the host ended them, by provider: each the `startedAt` of the one
 * meant, so a later sign-in to that provider shows.
 */
export type Dropped = ReadonlyMap<string, number>;

/** Keeps only the closed sign-ins the host still runs: one it ended, or no longer lists, leaves nothing behind. */
export const pruneDropped = (dropped: Dropped, signIns: readonly SignIn[]): Dropped => {
  const kept = new Map([...dropped].filter(([provider, startedAt]) => live(signIns, provider)?.startedAt === startedAt));
  return kept.size === dropped.size ? dropped : kept;
};

/** Each device code's deadline on this page's clock (undefined: it does not expire), by code. */
export type Deadlines = ReadonlyMap<string, number | undefined>;

/** Keeps the deadlines of the codes a running sign-in shows: a code is not shown again, so the others go. */
export const pruneDeadlines = (deadlines: Deadlines, signIns: readonly SignIn[]): Deadlines => {
  const shown = new Set(signIns.flatMap((signIn) => (signIn.ended === undefined && signIn.step.type === "code" ? [signIn.step.code] : [])));
  const kept = new Map([...deadlines].filter(([code]) => shown.has(code)));
  return kept.size === deadlines.size ? deadlines : kept;
};

/** The Providers page's dialogs, as `Dialogs` names them. Each opening's subject is the provider's id, where it has one. */
export const CONNECT_DIALOG = "providers.connect";
export const CUSTOM_DIALOG = "providers.custom";
export const LOGOUT_DIALOG = "providers.logout";

/** Where a running sign-in is now, for the notice that offers it. */
export interface Away {
  /** Sign-ins this page cancelled. */
  readonly dropped: Dropped;
  /** Sign-ins the person dismissed here, which run on. */
  readonly setAside: Dropped;
  /** The provider whose sign-in the connect dialog shows now. */
  readonly shown: string | undefined;
  /** The provider whose sign-in this page keeps out of the dialog (`hiddenOwn`). */
  readonly hidden: string | undefined;
}

/**
 * The sign-ins a notice offers to open: running, waiting on the person, and shown nowhere on this page. A sign-in
 * another client started never opens a dialog of itself, so it shows here. So does this page's own once another
 * dialog took its dialog's place.
 */
export const offered = (signIns: readonly SignIn[], away: Away): readonly SignIn[] =>
  signIns.filter(
    (signIn) =>
      signIn.ended === undefined &&
      waitsOnPerson(signIn) &&
      signIn.provider !== away.shown &&
      signIn.provider !== away.hidden &&
      away.dropped.get(signIn.provider) !== signIn.startedAt &&
      away.setAside.get(signIn.provider) !== signIn.startedAt,
  );

/** A sign-in field's answer to the step it was drawn for: typed, sent and awaited, or taken by the host. */
export type Answer =
  | { readonly _tag: "Editing"; readonly value: string }
  | { readonly _tag: "Sending"; readonly value: string }
  | { readonly _tag: "Sent"; readonly value: string };

export const editing = (value = ""): Answer => ({ _tag: "Editing", value });

/** What is typed shows while it can still be sent. */
export const typed = (answer: Answer, value: string): Answer => (answer._tag === "Editing" ? { _tag: "Editing", value } : answer);

/** Sends `answer` once: another Enter or click while it is sent, or after the host took it, sends nothing. */
export const submitted = (answer: Answer): Answer => (answer._tag === "Editing" ? { _tag: "Sending", value: answer.value } : answer);

/** The host took the answer, or it did not reach it: then it can be sent again. */
export const answerSettled = (answer: Answer, ok: boolean): Answer =>
  answer._tag !== "Sending" ? answer : ok ? { _tag: "Sent", value: answer.value } : { _tag: "Editing", value: answer.value };
