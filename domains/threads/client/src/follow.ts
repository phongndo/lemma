import { batch, effect, memo, on, ownSignal, untrack } from "@lemma/web";
import type { Accessor, ClientService } from "@lemma/web";
import { isHostError } from "@lemma/contracts";
import { AgentChannels } from "@lemma/agent";
import type { AgentActivity, QueuedPrompt } from "@lemma/agent";
import { branchOf, SessionChannels } from "@lemma/sessions";
import type { SessionEvent, SessionInfo } from "@lemma/sessions";
import {
  appendLog,
  appendOutput,
  applyDelta,
  createFinished,
  emptyLive,
  endTurn,
  growBranch,
  joinLive,
  LEAVING_MS,
  logFailure,
  newerQueue,
  noteEnded,
  noteLogged,
  recentRequests,
  reconcileLive,
  resolveLeaf,
  waitingPrompts,
} from "@lemma/threads";
import type { Finished, KnownQueue, LiveState, LogState, ThreadsService, WalkedBranch } from "@lemma/threads";
import type { Handle } from "./shared.ts";

/** How long a preloaded log stays fresh enough to open with (ms). */
export const PRELOAD_MS = 15_000;
/** How many threads left lately keep their logs, to open again at once. */
export const RECENT_THREADS = 4;
/**
 * About how many bytes those logs keep at most, all told (`sizeOf`): the oldest left goes first past it, and a log
 * larger alone is not kept. Images and screenshots in a log make most of it.
 */
export const RECENT_BYTES = 32 * 1024 * 1024;
/** Deltas and tool output waiting for a frame past this many are applied at once: a hidden tab gets no frames. */
export const QUEUE_LIMIT = 256;

/**
 * About how many bytes `value` holds: its strings' lengths, and a little for each other value and each object. Cheap:
 * a string's length is not read char by char. Read once for each event, as it is appended to the open thread's log.
 */
export const sizeOf = (value: unknown): number => {
  if (typeof value === "string") return value.length;
  if (typeof value !== "object" || value === null) return 8;
  let total = 32;
  if (Array.isArray(value)) for (const each of value) total += sizeOf(each);
  else for (const [key, each] of Object.entries(value)) total += key.length + sizeOf(each);
  return total;
};

/** The open thread as it is followed (`followOpen`): what `Threads` shows of it, and what the agent's activity tells it. */
export interface OpenThread extends Pick<ThreadsService, "branch" | "log" | "live" | "queue" | "preload"> {
  /** Settles once the open thread's log has first loaded, or it was left. */
  readonly opened: () => Promise<void>;
  /** Applies the deltas and output waiting for a frame: what streamed before an activity comes first. */
  readonly flush: () => void;
  /** The open thread's queue, as the agent reported it: an older report never replaces a newer. */
  readonly reportQueue: (report: KnownQueue) => void;
  /** The open thread's turn ended, as the agent said. */
  readonly turnEnded: (turnId: string) => void;
  /** A prompt is being taken out of the open thread's queue here: it is gone, not waiting for the log to place it. */
  readonly withdrawing: (requestId: string) => void;
}

/**
 * Follows the thread `threads.activeId` names: its `sessions.log` and its `agent.output`, in place of the last one's.
 * The output opens, and opens again after a reconnect, with what the agent has of the thread beyond its log (a turn
 * running since before this page saw it: its output so far; and the queue), so a thread opened or reconnected midway
 * shows it all; that may be older than the log that arrived first, so it is checked against the log as it stands.
 */
export const followOpen = (
  plugin: Handle,
  client: ClientService,
  threads: { readonly activeId: Accessor<string | undefined>; readonly active: Accessor<SessionInfo | undefined> },
): OpenThread => {
  // Event arrays and streaming drafts change often and are replaced wholesale.
  const [events, setEvents] = ownSignal<readonly SessionEvent[]>([], { equals: false });
  // Set again on every `subscribed` (a reconnect, a plugin withdrawn): a state that says the same is no change.
  const [log, setLog] = ownSignal<LogState>({ loaded: true }, { equals: (a, b) => a.loaded === b.loaded && a.error === b.error });
  /** The open thread's drafts and running tools' output: only the thread shown keeps them, and opening one asks the agent for its own. */
  const [live, setLive] = ownSignal<LiveState>(emptyLive);
  /** What is over of the open thread's live output: its log's events noted as they are appended, and the turns the agent ended. */
  let finished: Finished = createFinished();
  /** The open thread's queue as the agent last reported it, with its revision: an older report never replaces a newer. */
  const [queue, setQueue] = ownSignal<KnownQueue | undefined>(undefined);
  /**
   * Prompts that left the open thread's queue and may not be in its log yet, which reaches the page on a channel of
   * its own: they still wait (`waitingPrompts`) until the log has them, or for `LEAVING_MS`. Not the ones withdrawn
   * here (`withdrawn`), which are gone.
   */
  const [leaving, setLeaving] = ownSignal<readonly QueuedPrompt[]>([]);
  let withdrawn = new Set<string>();
  const reportQueue = (report: KnownQueue) => {
    const known = queue();
    const next = newerQueue(known, report);
    if (next === known) return;
    const left = (known?.queue ?? []).filter(
      (prompt) => !withdrawn.has(prompt.requestId) && !next.queue.some((queued) => queued.requestId === prompt.requestId),
    );
    batch(() => {
      setQueue(next);
      if (left.length === 0) return;
      setLeaving((all) => [...all, ...left]);
      plugin.after(LEAVING_MS, () => setLeaving((all) => all.filter((prompt) => !left.includes(prompt))));
    });
  };

  const leaf = memo(() => resolveLeaf(events(), threads.active()?.leaf, threads.active()?.lastSeq));
  /** The log and leaf the branch was last read from, to go on from as the log grows. */
  let walked: WalkedBranch | undefined;
  /**
   * The branch shown, root to leaf. A log grown at its end along the branch (a turn appending) extends the last one
   * (`growBranch`): `branchOf` maps the whole log, and this runs on every event appended.
   */
  const branch = memo(() => {
    const all = events();
    const at = leaf();
    const last = walked;
    const next = (last === undefined ? undefined : growBranch(last, all, at)) ?? branchOf(all, at);
    walked = { events: all, leaf: at, branch: next };
    return next;
  });
  let previous: readonly QueuedPrompt[] = [];
  const waiting = memo(() => (previous = waitingPrompts(queue()?.queue ?? [], leaving(), branch(), previous)));
  // One the log has placed leaves for good, as it arrives: `waitingPrompts` reads only the log's last turns, which
  // move on past it.
  effect(() => {
    const left = leaving();
    if (left.length === 0) return;
    const placed = recentRequests(branch());
    if (left.some((prompt) => placed.has(prompt.requestId))) setLeaving(left.filter((prompt) => !placed.has(prompt.requestId)));
  });

  const updateLive = (update: (state: LiveState) => LiveState): void => {
    const current = live();
    const next = update(current);
    if (next !== current) setLive(next);
  };

  /** Logs fetched before their thread opened (a link to it hovered): opening one follows on from it. */
  const preloaded = new Map<string, { readonly at: number; readonly events: Promise<readonly SessionEvent[]> }>();
  const fresh = (found: { readonly at: number } | undefined) => found !== undefined && Date.now() - found.at < PRELOAD_MS;
  const preload = (sessionId: string) => {
    if (sessionId === threads.activeId() || fresh(preloaded.get(sessionId))) return;
    for (const [id, found] of preloaded) if (!fresh(found)) preloaded.delete(id);
    const fetched = client.channel.call(SessionChannels.events, { sessionId });
    // A failed preload is only a missed head start: opening reads the whole log.
    fetched.catch(() => preloaded.delete(sessionId));
    preloaded.set(sessionId, { at: Date.now(), events: fetched });
  };

  /**
   * The logs of the threads left lately, by id, the latest left last. Opening one again shows it in the same task, with
   * no wait on the host, and follows on from its last event, as a preloaded log does. A log is kept only once it has
   * loaded whole and without a fault, with its size (`sizeOf`), within `RECENT_BYTES` all told. It is read whole again
   * instead when the thread is damaged (`SessionInfo.damaged`: the host reads it only up to the damage) or its `lastSeq`
   * is behind what was kept.
   */
  interface Kept {
    readonly events: readonly SessionEvent[];
    readonly bytes: number;
  }
  const recent = new Map<string, Kept>();
  const keepRecent = (sessionId: string, kept: Kept) => {
    recent.delete(sessionId);
    recent.set(sessionId, kept);
    let total = 0;
    for (const each of recent.values()) total += each.bytes;
    for (const [id, each] of recent) {
      if (recent.size <= RECENT_THREADS && total <= RECENT_BYTES) break;
      recent.delete(id);
      total -= each.bytes;
    }
  };
  const takeRecent = (sessionId: string): Kept | undefined => {
    const kept = recent.get(sessionId);
    recent.delete(sessionId);
    const listed = untrack(threads.active);
    const last = kept?.events.at(-1)?.seq ?? 0;
    if (kept === undefined || listed?.id !== sessionId || listed.damaged !== undefined || listed.lastSeq < last) return undefined;
    return kept;
  };
  /** The thread whose log `events` holds now, and about how many bytes it holds (`sizeOf`), added up as it is appended. */
  let shown: string | undefined;
  let shownBytes = 0;

  // Deltas and tool output arrive many times a frame; they are applied together, once per frame, in order.
  let deltas: Extract<AgentActivity, { type: "delta" | "tool-output" }>[] = [];
  let frame: number | undefined;
  const flush = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    if (deltas.length === 0) return;
    const pending = deltas;
    deltas = [];
    // Output comes on a stream of its own, so it can come after the log, or the agent, said its step or turn is over.
    updateLive((state) =>
      reconcileLive(
        pending.reduce(
          (next, event) =>
            event.type === "delta"
              ? applyDelta(next, event.turnId, event.stepId, event.event, event.seq)
              : appendOutput(next, event.toolCallId, event.chunk, event.offset),
          state,
        ),
        finished,
      ),
    );
  };
  plugin.onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
  });

  /** The open thread's model and tool output (`agent.output`). */
  const followOutput = (sessionId: string) =>
    client.follow(AgentChannels.output, { sessionId }, (element) => {
      if (element.type !== "subscribed") {
        deltas.push(element);
        if (deltas.length >= QUEUE_LIMIT) flush();
        else frame ??= requestAnimationFrame(flush);
        return;
      }
      const { view } = element;
      batch(() => {
        // What streamed before it is older: it applies first.
        flush();
        updateLive((state) => joinLive(state, view, finished));
        if (view !== undefined) reportQueue({ queue: view.queue, revision: view.queueRevision });
      });
    });

  /** The open thread's `sessions.log`, and its `agent.output`. */
  let stopLog: (() => void) | undefined;
  let stopOutput: (() => void) | undefined;
  plugin.onCleanup(() => {
    stopLog?.();
    stopOutput?.();
  });
  let opened: Promise<void> = Promise.resolve();
  const open = (sessionId: string | undefined) => {
    stopLog?.();
    stopOutput?.();
    stopLog = stopOutput = undefined;
    const left = untrack(log);
    if (shown !== undefined && shown !== sessionId && left.loaded && left.error === undefined && untrack(events).length > 0) {
      keepRecent(shown, { events: untrack(events), bytes: shownBytes });
    }
    shown = sessionId;
    shownBytes = 0;
    // What streamed belongs to the thread left.
    deltas = [];
    batch(() => {
      setEvents([]);
      setLog({ loaded: sessionId === undefined });
      setLive(emptyLive);
      finished = createFinished();
      setQueue(undefined);
      setLeaving([]);
      withdrawn = new Set();
    });
    if (sessionId === undefined) {
      opened = Promise.resolve();
      return;
    }
    let first!: () => void;
    opened = new Promise((resolve) => (first = resolve));
    /** Appends what follows the log's last event: `bytes`, what it holds when known (a kept log's), else read. */
    const append = (incoming: readonly SessionEvent[], bytes?: number) => {
      const before = untrack(events);
      const next = appendLog(before, incoming);
      if (next === before) return;
      if (bytes !== undefined && next.length === incoming.length) shownBytes += bytes;
      else for (let at = before.length; at < next.length; at++) shownBytes += sizeOf(next[at]);
      setEvents(next);
      // Only what was appended is read: what is over of the rest was noted as it came.
      noteLogged(finished, next, before.length);
      updateLive((state) => reconcileLive(state, finished));
    };
    // Leaving the thread settles `opened` too, so a `select` of it never waits on a log no longer read.
    let gone = false;
    stopLog = () => {
      gone = true;
      first();
    };
    const follow = (head: readonly SessionEvent[], bytes?: number) => {
      if (gone) return;
      if (head.length > 0) {
        batch(() => {
          append(head, bytes);
          setLog({ loaded: true });
        });
        first();
      }
      // The log after the last event this page has, then each one appended: again after a reconnect or a reload.
      const unfollow = client.follow(
        SessionChannels.log,
        () => ({ sessionId, after: untrack(events).at(-1)?.seq ?? 0 }),
        (update) => {
          batch(() => {
            append(update.type === "subscribed" ? update.events : [update.event]);
            if (update.type === "subscribed") setLog({ loaded: true });
          });
          first();
        },
        (error) => {
          // A reload opens it again at once, a dropped connection once it is back, and the channel not served
          // (`sessions` being replaced) once it is listed, each from the last event this page has; what else ends it
          // is said (`logFailure`).
          if (isHostError(error, "Withdrawn")) return;
          const failure = logFailure(error);
          if (failure !== undefined) setLog({ loaded: true, error: failure });
          first();
        },
      );
      stopLog = () => {
        unfollow();
        first();
      };
    };
    const warm = preloaded.get(sessionId);
    preloaded.delete(sessionId);
    const kept = takeRecent(sessionId);
    if (kept !== undefined) follow(kept.events, kept.bytes);
    else if (fresh(warm)) warm!.events.then(follow, () => follow([]));
    else follow([]);
    stopOutput = followOutput(sessionId);
  };
  effect(on(threads.activeId, open));
  // The thread shown, found damaged since its log was read (opening it again found what its listing missed, or it was
  // changed on disk): the host reads it up to the damage now, so a log shown past that is read whole again.
  const damage = memo(() => {
    const listed = threads.active();
    return listed?.damaged === undefined ? undefined : `${listed.id}:${listed.damaged.line}`;
  });
  effect(
    on(damage, (now) => {
      const listed = untrack(threads.active);
      if (now === undefined || listed === undefined || listed.id !== shown) return;
      if ((untrack(events).at(-1)?.seq ?? 0) > listed.lastSeq) open(listed.id);
    }),
  );

  return {
    branch,
    log,
    live,
    queue: waiting,
    preload,
    opened: () => opened,
    flush,
    reportQueue,
    turnEnded: (turnId) => {
      noteEnded(finished, turnId);
      updateLive((state) => endTurn(state, turnId));
    },
    withdrawing: (requestId) => {
      // Gone once the agent has it out, not kept waiting for a log that will never have it.
      withdrawn.add(requestId);
      setLeaving((all) => all.filter((prompt) => prompt.requestId !== requestId));
    },
  };
};
