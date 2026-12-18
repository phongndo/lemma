import { abortSignal, currentOwner, get, set, state, stateOf } from "./reactive.ts";
import type { State } from "./reactive.ts";

/*
 * Work in flight, kept per target: what a page does to many things at once (a plugin restarted, a switch turned), and
 * what it reads for an input that changes (a directory's branches, a project's modes). Each run takes a `seq`, and its
 * end applies only while its target still holds that `seq`: a late reply never undoes a newer one, and work on one
 * target never clears another's. The moves are pure functions beside each type; `createOps` and `createLoads` keep
 * them in an atom that lives as long as the owner they are made in (a plugin's setup, or an instance's `owned`).
 */

/** A target's work: running, showing `value` meanwhile, or failed. A target with no work has no entry. */
export type Op<V> =
  | { readonly _tag: "Running"; readonly seq: number; readonly value: V }
  | { readonly _tag: "Failed"; readonly seq: number; readonly value: V; readonly error: unknown };

/** `ops` with `seq` running on `target`, showing `value`: it replaces whatever the target held. */
export const opStarted = <K, V>(ops: ReadonlyMap<K, Op<V>>, target: K, seq: number, value: V): ReadonlyMap<K, Op<V>> =>
  new Map(ops).set(target, { _tag: "Running", seq, value });

/**
 * `ops` once `seq` on `target` has ended: the target idle, or failed with `failure.error`. Unchanged unless the target
 * still runs `seq`, so an earlier run's end leaves a later one running.
 */
export const opEnded = <K, V>(ops: ReadonlyMap<K, Op<V>>, target: K, seq: number, failure?: { readonly error: unknown }): ReadonlyMap<K, Op<V>> => {
  const now = ops.get(target);
  if (now === undefined || now.seq !== seq) return ops;
  switch (now._tag) {
    case "Failed":
      return ops;
    case "Running": {
      const next = new Map(ops);
      if (failure === undefined) next.delete(target);
      else next.set(target, { _tag: "Failed", seq, value: now.value, error: failure.error });
      return next;
    }
  }
};

/** Work on many targets at once, each target's runs one after another. */
export interface Ops<K, V> {
  /** The target's work now, read as an accessor: undefined while it has none. */
  readonly of: (target: K) => Op<V> | undefined;
  /** Whether any target runs now, read as an accessor. */
  readonly busy: () => boolean;
  /**
   * Runs `work` on `target` once the runs already there have ended, showing `value` from now. Settles as `work` does;
   * a failure stays as the target's `Failed` until its next run. `work`'s signal aborts when the owner ends, and a run
   * still waiting then never starts. A later run does not abort it: each is something the person asked for.
   */
  readonly run: <A>(target: K, value: V, work: (signal: AbortSignal) => Promise<A>) => Promise<A>;
}

/** The atom a helper keeps its map in: the current owner's, or the page's outside one. */
const mapState = <K, T>(): State<ReadonlyMap<K, T>> => {
  const owner = currentOwner();
  const none: ReadonlyMap<K, T> = new Map();
  return owner === undefined ? state(none) : stateOf(owner, none);
};

/** Per-target work, kept for as long as the current owner lasts. */
export const createOps = <K, V = undefined>(): Ops<K, V> => {
  const ops = mapState<K, Op<V>>();
  const ending = abortSignal();
  const tails = new Map<K, Promise<unknown>>();
  let seq = 0;
  return {
    of: (target) => get(ops).get(target),
    busy: () => [...get(ops).values()].some((op) => op._tag === "Running"),
    run: (target, value, work) => {
      const mine = ++seq;
      set(ops, (now) => opStarted(now, target, mine, value));
      const ran = (tails.get(target) ?? Promise.resolve())
        .then(() => (ending.throwIfAborted(), work(ending)))
        .then(
          (result) => (set(ops, (now) => opEnded(now, target, mine)), result),
          (error: unknown) => {
            set(ops, (now) => opEnded(now, target, mine, { error }));
            throw error;
          },
        );
      const tail = ran.catch(() => undefined);
      tails.set(target, tail);
      void tail.then(() => tails.get(target) === tail && tails.delete(target));
      return ran;
    },
  };
};

/** What a read for one key ended with: found, or failed. */
export type Settled<V> =
  | { readonly _tag: "Loaded"; readonly seq: number; readonly value: V }
  | { readonly _tag: "Failed"; readonly seq: number; readonly error: unknown };

/** What a read for one key found: on its way (with what the read before ended with), or ended. */
export type Load<V> = { readonly _tag: "Loading"; readonly seq: number; readonly last: Settled<V> | undefined } | Settled<V>;

/** What `load` shows: how the latest read ended, or the read before while it is read again. */
export const settled = <V>(load: Load<V> | undefined): Settled<V> | undefined => (load?._tag === "Loading" ? load.last : load);

/** The value `load` shows (`settled`), if it is one that was found. */
export const loaded = <V>(load: Load<V> | undefined): V | undefined => {
  const shown = settled(load);
  return shown?._tag === "Loaded" ? shown.value : undefined;
};

/** `loads` with `key` read again by `seq`, keeping what it showed. */
export const loadStarted = <K, V>(loads: ReadonlyMap<K, Load<V>>, key: K, seq: number): ReadonlyMap<K, Load<V>> =>
  new Map(loads).set(key, { _tag: "Loading", seq, last: settled(loads.get(key)) });

/** `loads` once `seq`'s read of `key` has answered; unchanged unless `key` still waits for `seq`. */
export const loadEnded = <K, V>(
  loads: ReadonlyMap<K, Load<V>>,
  key: K,
  seq: number,
  answer: { readonly value: V } | { readonly error: unknown },
): ReadonlyMap<K, Load<V>> => {
  const now = loads.get(key);
  if (now?._tag !== "Loading" || now.seq !== seq) return loads;
  return new Map(loads).set(key, "value" in answer ? { _tag: "Loaded", seq, value: answer.value } : { _tag: "Failed", seq, error: answer.error });
};

/** Reads kept per key, the latest read of each key the one that applies. */
export interface Loads<K, V> {
  /** What is known of `key`, read as an accessor. */
  readonly of: (key: K) => Load<V> | undefined;
  /** What `key` shows (`loaded`), read as an accessor. */
  readonly value: (key: K) => V | undefined;
  /**
   * Reads `key` with `fetch`; its answer applies unless a later read of `key` started. `fetch`'s signal aborts when a
   * later read of `key` starts, so the work it replaced stops, or when the owner ends. Settles as the latest read of
   * `key` does, so no caller sees the abort of a read a later one replaced; once the owner has ended, with that abort.
   */
  readonly load: (key: K, fetch: (signal: AbortSignal) => Promise<V>) => Promise<V>;
}

/** Keyed reads, kept for as long as the current owner lasts. */
export const createLoads = <K, V>(): Loads<K, V> => {
  const loads = mapState<K, Load<V>>();
  const ending = abortSignal();
  // Each key's latest read: the one whose end answers the callers of the reads it replaced.
  const reads = new Map<K, { readonly stop: AbortController; readonly done: Promise<V> }>();
  let seq = 0;
  const answer = (key: K, read: { readonly done: Promise<V> }): Promise<V> => {
    const own = <A>(end: () => A) => {
      const latest = reads.get(key);
      return latest === undefined || latest === read || ending.aborted ? end() : answer(key, latest);
    };
    return read.done.then(
      (value) => own(() => value),
      (error: unknown) => own(() => Promise.reject(error)),
    );
  };
  return {
    of: (key) => get(loads).get(key),
    value: (key) => loaded(get(loads).get(key)),
    load: (key, fetch) => {
      const mine = ++seq;
      reads.get(key)?.stop.abort();
      const stop = new AbortController();
      const signal = AbortSignal.any([ending, stop.signal]);
      set(loads, (now) => loadStarted(now, key, mine));
      const done = Promise.resolve()
        .then(() => fetch(signal))
        .then(
          (value) => (set(loads, (now) => loadEnded(now, key, mine, { value })), value),
          (error: unknown) => {
            set(loads, (now) => loadEnded(now, key, mine, { error }));
            throw error;
          },
        );
      const read = { stop, done };
      reads.set(key, read);
      return answer(key, read);
    },
  };
};
