import type { AttentionState, ThreadAttention } from "@lemma/threads";

/** The states a thread tells the person of: it waits on them, or a turn failed or finished. At work, it tells nobody. */
export type Told = Exclude<AttentionState, "working">;
export const TOLD: readonly Told[] = ["waiting", "failed", "done"];

/**
 * How a state reaches the person: a notice in the app while they are looking at it, a system notification while they
 * are not, a count on the app's icon (and the page's title), a sound.
 */
export type Channel = "notice" | "system" | "badge" | "sound";
export const CHANNELS: readonly Channel[] = ["notice", "system", "badge", "sound"];

/** Where the app's notices stack. */
export type Corner = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";
export const CORNERS: readonly Corner[] = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];

/** What the person chose: the channels each state reaches them by, and where notices stack. */
export interface Prefs {
  readonly channels: Readonly<Record<Told, readonly Channel[]>>;
  readonly corner: Corner;
}

/**
 * Everything for what needs the person; a finished turn makes no sound. Notices stack at the top right, under the
 * header and the toasts, clear of the composer and its send button.
 */
export const DEFAULT_PREFS: Prefs = {
  channels: {
    waiting: ["notice", "system", "badge", "sound"],
    failed: ["notice", "system", "badge", "sound"],
    done: ["notice", "system", "badge"],
  },
  corner: "top-right",
};

const isChannel = (value: unknown): value is Channel => typeof value === "string" && (CHANNELS as readonly string[]).includes(value);
const isCorner = (value: unknown): value is Corner => typeof value === "string" && (CORNERS as readonly string[]).includes(value);

/** Prefs as stored, as far as they read: a state or field missing or of another shape keeps its default. */
export const readPrefs = (stored: unknown): Prefs => {
  if (typeof stored !== "object" || stored === null) return DEFAULT_PREFS;
  const { channels, corner } = stored as { readonly channels?: unknown; readonly corner?: unknown };
  const of = (state: Told): readonly Channel[] => {
    const value = typeof channels === "object" && channels !== null ? (channels as Record<string, unknown>)[state] : undefined;
    return Array.isArray(value) ? CHANNELS.filter((channel) => value.some((item) => isChannel(item) && item === channel)) : DEFAULT_PREFS.channels[state];
  };
  return { channels: { waiting: of("waiting"), failed: of("failed"), done: of("done") }, corner: isCorner(corner) ? corner : DEFAULT_PREFS.corner };
};

/** Prefs with `channel` on or off for `state`, the channels kept in their own order. */
export const withChannel = (prefs: Prefs, state: Told, channel: Channel, on: boolean): Prefs => {
  const now = new Set(prefs.channels[state]);
  if (on) now.add(channel);
  else now.delete(channel);
  return { ...prefs, channels: { ...prefs.channels, [state]: CHANNELS.filter((item) => now.has(item)) } };
};

export const tellsBy = (prefs: Prefs, state: Told, channel: Channel): boolean => prefs.channels[state].includes(channel);

/** A thread newly telling the person something: it began waiting (or waits on something new), or a turn failed or finished. */
export interface Arrival {
  readonly sessionId: string;
  readonly state: Told;
  readonly label: string;
  readonly since: number;
}

/**
 * What `after` tells that `before` did not: each thread now in a state it tells (`Told`) whose state, label, or time
 * changed, but those `quiet` keeps quiet (the thread the person is looking at; an agent's finished turn, which its
 * thread goes on with).
 */
export const arrivals = (
  before: ReadonlyMap<string, ThreadAttention>,
  after: ReadonlyMap<string, ThreadAttention>,
  quiet: (sessionId: string, state: Told) => boolean,
): Arrival[] => {
  const told: Arrival[] = [];
  for (const [sessionId, now] of after) {
    if (now.state === "working") continue;
    const was = before.get(sessionId);
    if (was !== undefined && was.state === now.state && was.label === now.label && was.since === now.since) continue;
    if (quiet(sessionId, now.state)) continue;
    told.push({ sessionId, state: now.state, label: now.label, since: now.since });
  }
  return told;
};

/**
 * Following the threads' attention to tell what arrives. What shows as the page loads was so before it (a reload),
 * and tells nothing: the threads waiting then, and the turns' ends not yet looked at. The watch is `Loading` until the
 * threads' list has loaded. It is `Settling` after, until every source of waits has heard what waits
 * (`ThreadWait.loaded`), since a source may hear after the list. The first value once all have heard is the baseline
 * what arrives is told against. A source that has not heard `SETTLE_MS` after the list is not waited for, so one that
 * never hears keeps the rest from telling only that long.
 */
export type Watch =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Settling" }
  | { readonly _tag: "Watching"; readonly last: ReadonlyMap<string, ThreadAttention> };

export const LOADING: Watch = { _tag: "Loading" };
const SETTLING: Watch = { _tag: "Settling" };

/** How long the watch settles at most, once the list has loaded, for the sources of waits to hear. */
export const SETTLE_MS = 10_000;

/** What the watch sees each time it looks. */
export interface Seen {
  /** The threads' attention now. */
  readonly attention: ReadonlyMap<string, ThreadAttention>;
  /** The threads' list has loaded. */
  readonly listed: boolean;
  /** Every source of waits has heard what waits (`ThreadWait.loaded`). */
  readonly heard: boolean;
  /** `SETTLE_MS` have passed since the watch began settling. */
  readonly overdue: boolean;
}

/** The watch after it sees `seen`, and what arrived with it (`arrivals`). */
export const watched = (
  watch: Watch,
  seen: Seen,
  quiet: (sessionId: string, state: Told) => boolean,
): { readonly watch: Watch; readonly arrived: readonly Arrival[] } => {
  switch (watch._tag) {
    case "Loading":
      return seen.listed ? watched(SETTLING, seen, quiet) : { watch, arrived: [] };
    case "Settling":
      return { watch: seen.heard || seen.overdue ? { _tag: "Watching", last: seen.attention } : watch, arrived: [] };
    case "Watching":
      return { watch: { _tag: "Watching", last: seen.attention }, arrived: arrivals(watch.last, seen.attention, quiet) };
  }
};

/**
 * A notice in the app: a thread telling the person what arrived, until it is answered, seen, or its time is up; or
 * Settings' sample of one (Try it), in words of its own, which no thread's change touches and which opens no thread.
 */
export type Notice =
  | { readonly _tag: "Thread"; readonly id: number; readonly arrival: Arrival }
  | { readonly _tag: "Sample"; readonly id: number; readonly state: Told; readonly label: string; readonly title: string; readonly project: string };

/** `notices` with `notice` last, a thread's in place of the one its thread showed, at most `atMost`: the newest. */
export const withNotice = (notices: readonly Notice[], notice: Notice, atMost: number): readonly Notice[] =>
  [...notices.filter((item) => notice._tag !== "Thread" || item._tag !== "Thread" || item.arrival.sessionId !== notice.arrival.sessionId), notice].slice(
    -atMost,
  );

/**
 * The notices still to show once the attention is `now`: a thread's goes once what it says is over (the thread
 * answered, or in another state), or its thread is `shown` to the person looking. A sample stays until its own time.
 */
export const stillTold = (notices: readonly Notice[], now: ReadonlyMap<string, ThreadAttention>, shown: string | undefined): readonly Notice[] =>
  notices.filter((item) => {
    if (item._tag === "Sample") return true;
    const current = now.get(item.arrival.sessionId);
    return item.arrival.sessionId !== shown && current !== undefined && current.state === item.arrival.state && current.label === item.arrival.label;
  });

/** A notice stays until it is over, with no time of its own: a thread waiting on the person. */
export const staysUntilOver = (notice: Notice): boolean => notice._tag === "Thread" && notice.arrival.state === "waiting";

/**
 * How many threads the app's icon counts: those in a state whose badge is on, but an agent's finished or failed turn
 * (its thread counts what needs the person).
 */
export const badgeCount = (attention: ReadonlyMap<string, ThreadAttention>, prefs: Prefs, isAgent: (sessionId: string) => boolean): number => {
  let count = 0;
  for (const [sessionId, item] of attention) {
    if (item.state === "working" || !tellsBy(prefs, item.state, "badge")) continue;
    if (item.state !== "waiting" && isAgent(sessionId)) continue;
    count++;
  }
  return count;
};

/** The page's title with the count in front, as a browser tab shows it: `(2) lemma`; the title alone for none. */
export const countedTitle = (title: string, count: number): string => (count > 0 ? `(${count}) ${title}` : title);
