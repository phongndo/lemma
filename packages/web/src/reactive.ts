import { Atom, AtomRegistry } from "effect/reactivity";

/*
 * The page's reactive state: Effect's atoms (`effect/reactivity`), held in one
 * registry for the whole page, which every plugin shares through `@lemma/web`.
 * A contract's reactive value is a `Readable` (an atom); a plugin's own state
 * is a `State` it made with `state`. Read one with `get`: inside a view drawn
 * with `live`, a `computed`, or an `effect`, the read is tracked, and what
 * read it runs again when it changes; elsewhere (an event handler, a timer) it
 * is a plain read.
 *
 * What `computed` and `effect` make inside an owner (a plugin's setup, made by
 * `defineWebPlugin`, or a `root`) lives until that owner ends. A computation
 * that throws is its owner's fault, reported through the owner's `onError`,
 * never the reader's: the reader gets the last value it had.
 */

/** A value that changes, which anything may read: an atom. */
export type Readable<T> = Atom.Atom<T>;
/** A value that changes, which its maker sets: a writable atom. */
export type State<T> = Atom.Writable<T, T>;

/** The page's one registry: every atom a plugin reads or sets is held in it. */
export const registry: AtomRegistry.AtomRegistry = AtomRegistry.make();

// ------------------------------------------------------------------ tracking

/** What a tracked read reports to: the computation or view that is reading. */
export interface Tracker {
  readonly read: <T>(atom: Readable<T>) => T;
}

let tracker: Tracker | undefined;

/** Runs `run` with `next` hearing its reads, then restores the tracker before it. */
export const tracking = <A>(next: Tracker | undefined, run: () => A): A => {
  const before = tracker;
  tracker = next;
  try {
    return run();
  } finally {
    tracker = before;
  }
};

/** The atom's value now: tracked inside a view, a `computed`, or an `effect`; a plain read elsewhere. */
export const get = <T>(atom: Readable<T>): T => (tracker === undefined ? registry.get(atom) : tracker.read(atom));

/** The value now, never tracked: what a computation reads without depending on it. */
export const peek = <T>(atom: Readable<T>): T => registry.get(atom);

/** Runs `run` with nothing tracking its reads. */
export const untrack = <A>(run: () => A): A => tracking(undefined, run);

/** Sets the state, to a value or to what `next` makes of the current one. */
export const set = <T>(atom: State<T>, next: T | ((current: T) => T)): void => {
  registry.set(atom, typeof next === "function" ? (next as (current: T) => T)(registry.get(atom)) : next);
};

/** Runs `run`, and tells what depends on the states it sets once, after it. */
export const batch = (run: () => void): void => Atom.batch(run);

/** Hears every change of `atom` (not its value now) until the returned stop. */
export const subscribe = <T>(atom: Readable<T>, listener: (value: T) => void): (() => void) => registry.subscribe(atom, listener);

// ------------------------------------------------------------------ owners

/** Where what a computation makes is cleaned up, and where its faults go. */
export interface Owner {
  readonly cleanups: (() => void)[];
  /** Hears a computation of this owner's that threw. Without one, the error is logged. */
  readonly onError: ((error: unknown) => void) | undefined;
  disposed: boolean;
}

let owner: Owner | undefined;

const ownedBy = <A>(next: Owner | undefined, run: () => A): A => {
  const before = owner;
  owner = next;
  try {
    return run();
  } finally {
    owner = before;
  }
};

const fault = (of: Owner | undefined, error: unknown) => {
  if (of?.onError !== undefined) of.onError(error);
  else console.error("lemma web: a computation failed", error);
};

const dispose = (of: Owner) => {
  if (of.disposed) return;
  of.disposed = true;
  for (const cleanup of of.cleanups.splice(0).reverse()) {
    try {
      cleanup();
    } catch (error) {
      fault(of, error);
    }
  }
};

/**
 * Runs `run` as a new owner: what it makes with `computed`, `effect`, and `onCleanup` ends when `dispose` is called,
 * and a computation of it that throws goes to `onError`. A root made inside another owner ends with it too, at once
 * when that owner has already ended.
 */
export const root = <A>(run: (dispose: () => void) => A, onError?: (error: unknown) => void): A => {
  const parent = owner;
  unowned("a root");
  const made: Owner = { cleanups: [], onError: onError ?? parent?.onError, disposed: false };
  const end = () => {
    dispose(made);
    // Out of its parent's list, so a root ended early is not kept until the parent ends.
    const at = parent?.cleanups.indexOf(end) ?? -1;
    if (at >= 0) parent!.cleanups.splice(at, 1);
  };
  parent?.cleanups.push(end);
  try {
    return ownedBy(made, () => run(end));
  } finally {
    if (parent?.disposed === true) end();
  }
};

/** Runs `cleanup` when the current owner ends (a plugin stops), or before an `effect` runs again. Outside any owner, it never runs. */
export const onCleanup = (cleanup: () => void): void => {
  unowned("a cleanup");
  if (owner === undefined) return;
  if (owner.disposed) cleanup();
  else owner.cleanups.push(cleanup);
};

/**
 * A signal aborted when the current owner ends: a plugin stopping, a view unmounting, or an `effect` running again.
 * Hand it to the work the owner starts (`client.channel.call(…, { signal })`, `fetch`), so the work stops with it.
 * Outside any owner, it never aborts.
 */
export const abortSignal = (): AbortSignal => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  return controller.signal;
};

/** The current owner, to hand on to work that runs later (`runWithOwner`). */
export const currentOwner = (): Owner | undefined => owner;

/** Runs `run` as `of`'s, as though it ran where `of` was current. */
export const runWithOwner = <A>(of: Owner | undefined, run: () => A): A => ownedBy(of, run);

// ------------------------------------------------------------------ making

export interface StateOptions<T> {
  /** When a new value counts as a change; `false`: every set does. Default: `Object.is`. */
  readonly equals?: false | ((a: T, b: T) => boolean);
}

/** What is drawing now, when a view is: what it makes that nothing ends is reported (see `state`). Set by `live.ts`. */
let drawing: string | undefined;

/**
 * Runs `run` as the draw of view `name`, for `live.ts`, under no owner: a view may draw inside whatever code changed
 * what it read (a `set` in a `root`), whose owner is not the view's. A `state` it makes is reported, and so is an
 * `effect`, a `computed`, a `root`, or an `onCleanup` it makes outside `owned`. With no `name`, `run` is no view's
 * draw: what the runtime makes for an instance, which may be drawn inside another's draw (an `island`).
 */
export const whileDrawing = <A>(name: string | undefined, run: () => A): A => {
  const before = drawing;
  drawing = name;
  try {
    return ownedBy(undefined, run);
  } finally {
    drawing = before;
  }
};

/** The plugin whose setup runs now, and the owner it runs as: a `state` made right under that owner is reported (see `state`). */
let setup: { readonly id: string; readonly owner: Owner | undefined } | undefined;

/** Runs `run` as plugin `id`'s setup, for `define.ts`, as the owner current now (the plugin's). */
export const whileSettingUp = <A>(id: string, run: () => A): A => {
  const before = setup;
  setup = { id, owner };
  try {
    return run();
  } finally {
    setup = before;
  }
};

/** The plugins reported for a state their setup made, each once. */
const setUp = new Set<string>();

/** The views reported for what they made as they drew, each once. */
const reported = new Set<string>();

/** Reports, once per view, that the view drawing now made `what` as it drew. */
const leaked = (what: string, advice: string) => {
  if (drawing === undefined || reported.has(drawing)) return;
  reported.add(drawing);
  console.error(`lemma web: "${drawing}" made ${what} as it drew, ${advice}`);
};

/** Reports what a view's render makes under no owner, which nothing ends: one per draw. */
const unowned = (what: string) => {
  if (owner === undefined)
    leaked(
      what,
      "under no owner, so nothing ends it. What an instance makes for itself is owned(model, name, make), and its cleanup onUnmount(model, name, cleanup).",
    );
};

/**
 * A state starting at `initial`, which keeps its value while nothing reads it and lasts as long as the page. It belongs
 * to no owner, even where one is current: a cache makes its states under whichever code first asks (the router's state
 * per route, a slot's items), and tying them to that code's owner would reset them when it ends. A state that should
 * end with an instance or a plugin says so: `ownState`, `ownSignal`, `stateOf`, or `local` in a view.
 *
 * Made as a view draws (in its render, or an `owned` maker it runs), a state is one per draw or per instance that
 * nothing frees, so it is reported, once per view, as an error. Made in a plugin's setup, it is one per restart, so it
 * is reported once per plugin too. A cache that a view's read or a setup may make first is `pageState`, which says so.
 */
export const state = <T>(initial: T, options: StateOptions<T> = {}): State<T> => {
  leaked(
    "a state",
    "which lasts as long as the page and is never freed. " +
      "Its own state is local(model, name, initial); what an owned maker builds is ownState(initial); a cache made on first read is pageState(initial).",
  );
  if (setup !== undefined && setup.owner === owner && !setUp.has(setup.id)) {
    setUp.add(setup.id);
    console.error(
      `lemma web: plugin "${setup.id}" made a state in its setup, which lasts as long as the page, so each restart leaves one behind. ` +
        "What it keeps for itself is ownState(initial) or ownSignal(initial), which end when it stops; a cache for the page's life is pageState(initial).",
    );
  }
  return pageState(initial, options);
};

/** A state that lasts as long as the page, made wherever: for a cache whose states outlive whoever first reads them. */
export const pageState = <T>(initial: T, options: StateOptions<T> = {}): State<T> => withEquals(Atom.make(initial).pipe(Atom.keepAlive) as State<T>, options);

const withEquals = <T>(made: State<T>, options: StateOptions<T>): State<T> => {
  if (options.equals === undefined) return made;
  const equals = options.equals === false ? () => false : options.equals;
  return made.pipe(Atom.withEquality<T>(equals));
};

/**
 * A state that lives as long as `of`: mounted until it ends, when the registry lets it go. For state whose lifetime is
 * an instance's or a plugin's, such as what a constructor returns to the owner that called it (`createNow`).
 */
export const stateOf = <T>(of: Owner, initial: T, options: StateOptions<T> = {}): State<T> => {
  const made = withEquals(Atom.make(initial) as State<T>, options);
  if (of.disposed) return made;
  of.cleanups.push(registry.mount(made));
  return made;
};

/** A state of the current owner's (`stateOf`), or of the page's where none is: what a constructor returns its caller. */
export const ownState = <T>(initial: T, options: StateOptions<T> = {}): State<T> =>
  owner === undefined ? state(initial, options) : stateOf(owner, initial, options);

/**
 * A value made from other atoms: `run` reads them with `get`, and runs again when one changes. Inside an owner it is
 * held (kept current) until the owner ends; outside one, it is worked out while something reads it. A `run` that
 * throws is its owner's fault, and the value stays the last one it made (`undefined` before any).
 */
export const computed = <T>(run: () => T, options: StateOptions<T> = {}): Readable<T> => {
  const of = owner;
  unowned("a computed");
  let last: T | undefined;
  let made: Readable<T> = Atom.readable((context) =>
    tracking({ read: (atom) => context.get(atom) }, () => {
      try {
        last = ownedBy(of, run);
        return last;
      } catch (error) {
        fault(of, error);
        return last as T;
      }
    }),
  );
  if (options.equals !== undefined) {
    const equals = options.equals === false ? () => false : options.equals;
    made = made.pipe(Atom.withEquality<T>(equals));
  }
  if (of !== undefined) {
    const unmount = registry.mount(made);
    onCleanup(unmount);
  }
  return made;
};

/**
 * Runs `run` now, and again whenever an atom it read with `get` changes, until the current owner ends. What `run`
 * registers with `onCleanup` runs before its next run and when it ends. A `run` that throws is its owner's fault.
 */
export const effect = (run: () => void): (() => void) => {
  const of = owner;
  unowned("an effect");
  let each: Owner | undefined;
  let stopped = false;
  const body = Atom.readable((context) => {
    if (each !== undefined) dispose(each);
    each = { cleanups: [], onError: of?.onError, disposed: false };
    const current = each;
    tracking({ read: (atom) => context.get(atom) }, () => {
      try {
        ownedBy(current, run);
      } catch (error) {
        fault(of, error);
      }
    });
    return {};
  });
  // Heard, it is worked out at once and after every change of what it read.
  const unsubscribe = registry.subscribe(body, () => {}, { immediate: true });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    if (each !== undefined) dispose(each);
  };
  onCleanup(stop);
  return stop;
};

/**
 * Runs `run` with `source`'s value each time it changes (with the value now, too, unless `defer`), without tracking
 * what `run` reads: Solid's `on`. Returns the stop, which the current owner also calls when it ends.
 */
export const watch = <T>(
  source: Readable<T> | (() => T),
  run: (value: T, previous: T | undefined) => void,
  options: { readonly defer?: boolean } = {},
): (() => void) => {
  let previous: T | undefined;
  let first = true;
  return effect(() => {
    const value = typeof source === "function" ? (source as () => T)() : get(source);
    const before = previous;
    previous = value;
    if (first && options.defer === true) {
      first = false;
      return;
    }
    first = false;
    untrack(() => run(value, before));
  });
};

// ------------------------------------------------------------------ accessors

/**
 * A reactive value read by calling it: what a contract hands out for state that changes (`client.status()`,
 * `slots.list(Pages)`). A function that reads atoms with `get` (or other accessors) is one, and is tracked wherever
 * it is called from a view, a `computed`, a `memo`, or an `effect`.
 */
export type Accessor<T> = () => T;
/** Sets a `signal`: to a value, or to what a function makes of the current one (wrap a function value: `set(() => fn)`). */
export type Setter<T> = (next: T | ((current: T) => T)) => T;

/** A state as an accessor and its setter. */
const asSignal = <T>(made: State<T>): [Accessor<T>, Setter<T>] => [
  () => get(made),
  (next) => {
    set(made, next);
    return registry.get(made);
  },
];

/** A state as an accessor and its setter, as Solid's `createSignal` gives: `const [count, setCount] = signal(0)`. */
export function signal<T>(): [Accessor<T | undefined>, Setter<T | undefined>];
export function signal<T>(initial: T, options?: StateOptions<T>): [Accessor<T>, Setter<T>];
export function signal<T>(initial?: T, options: StateOptions<T> = {}): [Accessor<T>, Setter<T>] {
  return asSignal(state(initial as T, options));
}

/** A `signal` that lives as long as `of` (`stateOf`): an instance's or a plugin's own, gone with it. */
export function signalOf<T>(of: Owner, initial: T, options: StateOptions<T> = {}): [Accessor<T>, Setter<T>] {
  return asSignal(stateOf(of, initial, options));
}

/** A `signal` of the current owner's (`ownState`): what a plugin's setup or an `owned` maker keeps for itself, gone with it. */
export const ownSignal = <T>(initial: T, options: StateOptions<T> = {}): [Accessor<T>, Setter<T>] => asSignal(ownState(initial, options));

/** A `computed` read as an accessor, as Solid's `createMemo` gives. */
export const memo = <T>(run: () => T, options: StateOptions<T> = {}): Accessor<T> => {
  const made = computed(run, options);
  return () => get(made);
};

/**
 * What an `effect` runs to depend on `deps` alone, as Solid's `on` does: `effect(on(source, (value, previous) => …))`.
 * `run` reads untracked; with `defer`, the first run only reads `deps`.
 */
export const on = <T, R>(
  deps: Accessor<T>,
  run: (value: T, previous: T | undefined) => R,
  options: { readonly defer?: boolean } = {},
): (() => R | undefined) => {
  let previous: T | undefined;
  let first = true;
  return () => {
    const value = deps();
    const before = previous;
    previous = value;
    if (first && options.defer === true) {
      first = false;
      return undefined;
    }
    first = false;
    return untrack(() => run(value, before));
  };
};

/**
 * Runs `run` once, after the current synchronous work (a plugin's setup, a view's first draw): Solid's `onMount`. A
 * `run` that throws is its owner's fault.
 */
export const onMount = (run: () => void): void => {
  const of = owner;
  queueMicrotask(() => {
    if (of?.disposed === true) return;
    try {
      runWithOwner(of, run);
    } catch (error) {
      fault(of, error);
    }
  });
};
