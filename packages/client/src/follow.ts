import { HostError } from "@lemma/contracts";
import type { ChannelDeclaration } from "@lemma/contracts";
import { safely } from "./host.ts";
import type { Host, StreamEnd } from "./host.ts";

/**
 * What `follow` uses of a connection: its status, its `channels-changed`
 * events, and opening a stream. A `Host` is one (the web app's and the
 * CLI's); so is a test's fake.
 */
export type Followable = Pick<Host, "status" | "onStatus" | "onEvent"> & { readonly channel: Pick<Host["channel"], "open"> };

/**
 * Where a `follow` is. Only an open stream has a `close`, and only one that has sent nothing yet can have been
 * `listed` meanwhile.
 *
 * - `waiting`: no stream open, until a connection or a `channels-changed` listing the channel opens one.
 * - `opening`: a stream opening, or open and has sent nothing yet, so it may still fail for want of a channel. `listed` once a
 *   listing came meanwhile: one that then fails crossed that listing, and opens again.
 * - `streaming`: a stream that has sent.
 * - `stopped`: closed by its caller, for good.
 */
type Following =
  | { readonly kind: "waiting" }
  | { readonly kind: "opening"; readonly close: () => void; readonly listed: boolean }
  | { readonly kind: "streaming"; readonly close: () => void }
  | { readonly kind: "stopped" };

/**
 * Keeps a channel stream open until the returned close: opened now if
 * connected, and anew on every new connection (a status `generation`), since
 * a stream ends with its connection; again at once when it ends `Withdrawn`,
 * its plugin stopped or replaced; and, after it ended otherwise (nothing
 * served it, say), when a `channels-changed` lists it, or at once if one
 * listed it while that opening was on its way, before the stream sent
 * anything: such a listing crossed the opening's failure. Each opening starts
 * afresh, so a domain's stream begins with `subscribed`, from which its
 * reader resyncs. `payload` may be a function, read at each opening
 * (`sessions.log` resumes `after` the last event its reader has). `onEnd`
 * hears each ending; closing from it stops following. Closing from
 * `onElement` or `onEnd` holds too when the host answers before its opening
 * returns: the stream closes, and nothing after is heard.
 *
 * The one reopen policy every client of a host's streams shares: the web
 * app's `Client.follow`, and the CLI's.
 */
export function follow<Payload, Success>(
  connection: Followable,
  channel: ChannelDeclaration<"stream", Payload, Success>,
  payload: Payload | (() => Payload),
  onElement: (element: Success) => void,
  onEnd?: StreamEnd,
): () => void;
export function follow(connection: Followable, id: string, payload: unknown, onElement: (element: unknown) => void, onEnd?: StreamEnd): () => void;
export function follow(
  connection: Followable,
  target: string | ChannelDeclaration,
  payload: unknown,
  onElement: (element: any) => void,
  onEnd?: StreamEnd,
): () => void {
  const id = typeof target === "string" ? target : target.id;
  const what = `Channel "${id}" listener failed`;
  let state: Following = { kind: "waiting" };
  /** The connection it last opened on: a new one opens it anew. */
  let generation: number | undefined;
  const open = () => {
    if (state.kind === "stopped") return;
    if (state.kind !== "waiting") state.close();
    state = { kind: "waiting" };
    if (connection.status().state !== "connected") return;
    // Whether this stream is the one followed: an ending, a close, or another opening ends it.
    let live = true;
    let close: (() => void) | undefined;
    // Opening from here on, before `open` returns: an element or an ending can come first, and a stop from either holds.
    state = {
      kind: "opening",
      close: () => {
        live = false;
        close?.();
      },
      listed: false,
    };
    close = connection.channel.open(
      target as string,
      typeof payload === "function" ? (payload as () => unknown)() : payload,
      (element) => {
        if (!live) return;
        if (state.kind === "opening") state = { kind: "streaming", close: state.close };
        safely(onElement, element, what);
      },
      (error) => {
        if (!live) return;
        live = false;
        const listed = state.kind === "opening" && state.listed;
        state = { kind: "waiting" };
        if (onEnd !== undefined) safely(onEnd, error, what);
        // Its plugin left: whatever answers for it now, at once. Listed while this open was on its way (an exclusive
        // replacement listed as nothing served the open): at once too. Else `channels-changed` says when one does.
        if ((error instanceof HostError && error.code === "Withdrawn") || listed) open();
      },
    );
    // Stopped before `open` returned, which had no stream to close then (or ended then, when closing it does nothing).
    if (!live) close();
  };
  const stops: (() => void)[] = [];
  const stop = () => {
    if (state.kind === "opening" || state.kind === "streaming") state.close();
    state = { kind: "stopped" };
    for (const each of stops.splice(0)) each();
  };
  stops.push(
    connection.onEvent((event) => {
      if (event.type !== "channels-changed" || !event.channels.some((channel) => channel.id === id)) return;
      if (state.kind === "waiting") open();
      else if (state.kind === "opening") state = { ...state, listed: true };
    }),
  );
  // Called at once with the status now: opened here if connected.
  stops.push(
    connection.onStatus((status) => {
      if (status.state !== "connected" || status.generation === generation) return;
      generation = status.generation;
      open();
    }),
  );
  return stop;
}
