import { Command, Component, Mount, Subscription, View } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { UiSchema } from "@effect/ui";
import { Effect, Fiber, Schema, Stream } from "effect";
import { currentOwner, onCleanup, registry, root, runWithOwner, state, stateOf, tracking } from "./reactive.ts";
import type { Owner, Readable, State } from "./reactive.ts";

/*
 * Views that follow the page's atoms. An Effect UI component draws again when
 * its Model changes; a live one also draws again when an atom its view read
 * with `get` changes, as a Solid component did with a signal. Each instance's
 * Model carries its own id (`live.fields`, set by `live.init`), which its view
 * and its one Subscription share: the view records what it read under that id,
 * and the Subscription sends `ChangedLive` when one of those changes, which
 * gives the Model a new identity, so the view runs again.
 *
 * A component of no state of its own is `live.view(name, render)`. One with a
 * Model of its own spreads `live` into its definition:
 *
 *   const Message = UiSchema.TaggedEnum({ ...live.message, ClickedToggle: {} });
 *   Html.component({ name: "Row", model: Schema.Struct({ ...live.fields, open: Schema.Boolean }), message: Message }).make({
 *     init: () => ({ ...live.init(), open: false }),
 *     update: { ChangedLive: ($) => ({ ...$.model }), ClickedToggle: ($) => $.evolve({ open: (open) => !open }) },
 *     subscriptions: live.subscriptions,
 *     view: live.track((h, model) => h.p(get(status))),
 *   });
 *
 * State an instance keeps for itself that need not be in its Model (a hover, a
 * draft) is `local(model, name, initial)`: an atom of that instance's, gone
 * when it unmounts.
 */

/** The id field a live component's Model carries. */
export const LiveId = Schema.String.annotate({ identifier: "LiveId" });

interface Tracked {
  /** The instance's own reactive owner: what `owned` makes, and what `onUnmount` registers, ends with it. */
  readonly owner: Owner | undefined;
  /** What the view read on its last draw, with each one's unsubscribe. */
  readonly reads: Map<Readable<unknown>, () => void>;
  /** Sends `ChangedLive` while the Subscription runs. */
  notify: (() => void) | undefined;
  /** A change heard before the Subscription started. */
  pending: boolean;
  /** The instance's own atoms (`local`), and what ends them. */
  readonly locals: Map<string, State<unknown>>;
  /** The values its last draw kept for later (`latest`). */
  readonly kept: Map<string, unknown>;
  /** What `owned` made, by name. */
  readonly owned: Map<string, unknown>;
  readonly dispose: () => void;
}

const instances = new Map<string, Tracked>();
let next = 0;

/** Where an instance's own computations report a throw: the plugin whose setup made its component. */
const onErrorOf = new Map<string, (error: unknown) => void>();

const tracked = (id: string): Tracked => {
  let found = instances.get(id);
  if (found === undefined) {
    let end = () => {};
    let owner: Owner | undefined;
    // Not under whatever draws: an instance ends when it unmounts, and its faults are its maker's.
    runWithOwner(undefined, () =>
      root((dispose) => {
        end = dispose;
        owner = currentOwner();
      }, onErrorOf.get(id)),
    );
    const made: Tracked = { owner, reads: new Map(), notify: undefined, pending: false, locals: new Map(), kept: new Map(), owned: new Map(), dispose: end };
    instances.set(id, made);
    found = made;
  }
  return found;
};

const changed = (instance: Tracked) => () => {
  if (instance.notify === undefined) instance.pending = true;
  else instance.notify();
};

/** Runs `draw` recording what it reads for the instance `id`, and follows exactly those after. */
const drawTracked = <A>(id: string, draw: () => A): A => {
  const instance = tracked(id);
  const read = new Set<Readable<unknown>>();
  const result = tracking(
    {
      read: (atom) => {
        read.add(atom);
        return registry.get(atom);
      },
    },
    draw,
  );
  for (const [atom, unsubscribe] of instance.reads) {
    if (read.has(atom)) continue;
    unsubscribe();
    instance.reads.delete(atom);
  }
  for (const atom of read) {
    if (instance.reads.has(atom)) continue;
    instance.reads.set(atom, registry.subscribe(atom, changed(instance)));
  }
  return result;
};

const release = (id: string) => {
  const instance = instances.get(id);
  if (instance === undefined) return;
  instances.delete(id);
  for (const unsubscribe of instance.reads.values()) unsubscribe();
  instance.reads.clear();
  instance.locals.clear();
  instance.kept.clear();
  instance.owned.clear();
  onErrorOf.delete(id);
  instance.dispose();
};

const LiveMessage = UiSchema.TaggedEnum({
  ChangedLive: {},
  // A `view`'s handler issuing a Command (`run`): only `view` handles it.
  Ran: { command: Schema.declare((_: unknown): _ is Command.Command<Component.Noop> => typeof _ === "object" && _ !== null) },
});

/** The Model a live component carries. */
export interface LiveModel {
  readonly live: string;
}

export const live = {
  /** Spread into a live component's message cases. */
  message: { ChangedLive: {} },
  /** Spread into a live component's Model fields. */
  fields: { live: LiveId },
  /** Spread into what its `init` returns: a fresh id for each instance. */
  init: (): LiveModel => ({ live: `live-${next++}` }),
  /*
   * Its `update` map handles `ChangedLive` with `($) => ({ ...$.model })`: a Model of a new identity, so the view draws
   * again. Written in the map, not spread from here, so the component's types stay its own.
   */
  /**
   * Its `subscriptions` (or among them): the one Subscription that follows what the view read, for as long as the
   * instance is mounted. Its end releases what the instance kept.
   */
  subscriptions: ({ model }: { readonly model: LiveModel }) => [
    // Direct: a change is sent to the instance as it happens, and Effect UI draws it in its next flush, a microtask
    // later. Through a Stream it waited for a fiber's turn, a task or more, so a view drew after the event that caused it.
    Subscription.direct<undefined, { readonly _tag: "ChangedLive" }>("live", model.live, undefined, (_context, controls) => {
      const id = model.live;
      const instance = tracked(id);
      instance.notify = () => controls.emit(LiveMessage.ChangedLive());
      if (instance.pending) {
        instance.pending = false;
        instance.notify();
      }
      return () => release(id);
    }),
  ],
  /** Its `view`, wrapped: what `draw` reads with `get` is followed. */
  track:
    <H, M extends LiveModel, A, Rest extends unknown[]>(draw: (h: H, model: M, ...rest: Rest) => A) =>
    (h: H, model: M, ...rest: Rest): A =>
      drawTracked(model.live, () => draw(h, model, ...rest)),
};

/**
 * An atom of one instance's own, made the first time its view asks for it by `name`, and gone when the instance
 * unmounts: what a Solid component kept in a `createSignal` of its own.
 */
export const local = <T>(model: LiveModel, name: string, initial: T | (() => T)): State<T> => {
  const instance = tracked(model.live);
  let found = instance.locals.get(name) as State<T> | undefined;
  if (found === undefined) {
    const value = typeof initial === "function" ? (initial as () => T)() : initial;
    // The instance's own, so the registry lets it go when the instance unmounts: a kept-alive atom it never removes.
    found = instance.owner === undefined ? state(value) : stateOf(instance.owner, value);
    instance.locals.set(name, found as State<unknown>);
  }
  return found;
};

/**
 * Keeps `value` as this draw's, and returns what reads the latest draw's: for a handler a `ref` attached once, which
 * runs after later draws (the props it should act on now). Not an atom: keeping a value draws nothing again.
 */
export const latest = <T>(model: LiveModel, name: string, value: T): (() => T) => {
  const instance = tracked(model.live);
  instance.kept.set(name, value);
  return () => instance.kept.get(name) as T;
};

/**
 * What `make` makes, once for the instance under `name`, as the instance's own: an `effect`, a `memo`, a clock
 * (`createNow`) made in it ends when the instance unmounts. Solid ran a component's body once; this is that body.
 */
export const owned = <T>(model: LiveModel, name: string, make: () => T): T => {
  const instance = tracked(model.live);
  if (instance.owned.has(name)) return instance.owned.get(name) as T;
  const made = runWithOwner(instance.owner, () => tracking(undefined, make));
  instance.owned.set(name, made);
  return made;
};

/** Runs `cleanup` when the instance unmounts (once, however many draws ask): Solid's `onCleanup` in a component. */
export const onUnmount = (model: LiveModel, name: string, cleanup: () => void): void => {
  owned(model, `unmount:${name}`, () => onCleanup(cleanup));
};

/**
 * What a view draws, as a prop: content a caller hands a part or a component (`children`, a `title`), written with the
 * caller's `h`. Its handlers are functions, so it draws wherever it is placed. Solid's `JSX.Element`.
 */
export type Content = View.Input<any, never>;

/** What `view` components send: only that what they read changed. */
export type LiveMessage = typeof LiveMessage.Type;
/** The builder a live view draws with. */
export type LiveH = Html.H<LiveMessage>;

/**
 * Props of any shape, unchecked: for what one plugin hands another's component (atoms, callbacks, parts), which no
 * Schema could encode. The page never encodes props.
 */
export const anyProps = <P>(): Schema.declare<P> => Schema.declare((_: unknown): _ is P => true);

/**
 * What a view draws, as one node: a component draws exactly one, so several side by side (a menu's items, a button and
 * its popup), or none (a closed palette), go in a fragment, which places its nodes in its parent's with none of its own
 * (patched into Effect UI: `patches/@effect__ui@0.0.0.patch`). An empty one holds an empty text, which keeps its place.
 */
const one = (drawn: unknown): unknown =>
  Array.isArray(drawn)
    ? { _tag: "Fragment", children: View.children(drawn as never) }
    : drawn === null || drawn === undefined || drawn === false || drawn === ""
      ? { _tag: "Fragment", children: [] }
      : drawn;

/**
 * A component of no state of its own, which draws `render` with its props and redraws when what it read changes:
 * most of a plugin's views. `slots` names the content a caller may hand it (`children`, by default none); the view
 * places each with `h.slots.<name>`.
 */
export const view = <P extends object = {}, const Sl extends string = never>(
  name: string,
  render: (h: Html.H<LiveMessage> & { readonly slots: { readonly [K in Sl]: View.Input<never> } }, props: P, model: LiveModel) => View.Input<LiveMessage>,
  options: { readonly slots?: readonly Sl[] } = {},
) => {
  // Made in a plugin's setup: what its instances make for themselves (`owned`) that throws is that plugin's fault.
  const onError = currentOwner()?.onError;
  return Html.component({
    name,
    props: anyProps<P>(),
    model: Schema.Struct(live.fields),
    message: LiveMessage,
    ...(options.slots === undefined ? {} : { slots: options.slots }),
  } as never).make({
    init: live.init,
    update: {
      ChangedLive: ($: { readonly model: LiveModel }) => ({ ...$.model }),
      Ran: ($: { readonly run: (command: unknown) => unknown }, { command }: { readonly command: unknown }) => $.run(command),
    },
    subscriptions: live.subscriptions,
    view: (h: any, model: LiveModel) => {
      if (onError !== undefined && !instances.has(model.live)) onErrorOf.set(model.live, onError);
      return drawTracked(model.live, () => one(render(h, h.props as P, model)));
    },
  } as never) as unknown as Component.Component<string, P, LiveModel, LiveMessage, never, never, Html.Elements, {}, Sl>;
};

/**
 * Components from a module loaded on the first draw of any of them, apart from the page's first script: with `load` a
 * dynamic import of the module, `lazyViews(load)("Preview")` draws its `Preview`, and nothing (a slot's fallback) until
 * it loads. Nothing else may import the module statically. Made in setup, a failed load is the plugin's fault; the next
 * draw loads again.
 */
export const lazyViews = <M extends Record<string, unknown>>(load: () => Promise<M>) => {
  const onError = currentOwner()?.onError;
  let loading: Promise<M> | undefined;
  const once = () =>
    (loading ??= load().catch((error: unknown) => {
      loading = undefined;
      if (onError === undefined) console.error("lemma web: a module of views failed to load", error);
      else onError(error);
      throw error;
    }));
  return <K extends keyof M & string>(name: K): M[K] => Component.lazy(name, () => once().then((module) => module[name] as never)) as unknown as M[K];
};

/**
 * What a `view`'s handler sends to issue `command`, an action's (`Action.make(args)`): `.on("click", run(Withdraw.make({ id })))`.
 * The component above it that `provide`s the action performs it.
 */
export const run = (command: Command.Command<Component.Noop>): LiveMessage => LiveMessage.Ran({ command });

/**
 * A mount that hands its element to `attach` (a Solid `ref`): for a widget that works on the DOM itself (a text
 * field's caret, a scroller, a third-party editor). What `attach` returns runs when the element goes. Only the first
 * render's `attach` runs: keep what changes in atoms it reads.
 */
const RefMount = Mount.make(
  "Ref",
  { args: { attach: Schema.declare((_: unknown): _ is (node: Element) => void | (() => void) => true) } },
  (node: Element, { attach }) =>
    Effect.scoped(
      Effect.acquireRelease(
        Effect.sync(() => attach(node)),
        (cleanup) => Effect.sync(() => (typeof cleanup === "function" ? cleanup() : undefined)),
      ).pipe(Effect.andThen(Effect.never)),
    ).pipe(Effect.as(Component.noop)),
);
export const ref = <E extends Element>(attach: (node: E) => void | (() => void)) => RefMount({ attach: attach as (node: Element) => void | (() => void) });

// ------------------------------------------------------------------ portals

type Render = (h: LiveH) => Content;

const PortalRoot = view<{ readonly render: Render }>("Portal", (h, props) => props.render(h));

/**
 * What the portal's mount keeps current: each draw of its caller hands it the render it drew with, and the root it
 * runs draws that, following what it reads.
 */
const PortalMount = Mount.make(
  "Portal",
  { args: { render: Schema.declare((_: unknown): _ is Render => typeof _ === "function") } },
  (_node: Element, { render }, changes) =>
    Effect.scoped(
      Effect.gen(function* () {
        const container = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const made = document.createElement("div");
            made.dataset.portal = "";
            document.body.append(made);
            return made;
          }),
          (made) => Effect.sync(() => made.remove()),
        );
        const root = yield* BrowserHost.mountEffect(PortalRoot, { render }, container);
        yield* Stream.runForEach(changes, ({ render: next }) => Effect.sync(() => root.setProps({ render: next })));
        return yield* Effect.never;
      }),
    ).pipe(Effect.as(Component.noop)),
);

/**
 * Draws `render` at the end of the page's body, outside every container, as Solid's `Portal` did: a menu or a dialog
 * no ancestor clips, filters, or stacks under, which stacks by the `--z-*` tokens. It goes when its caller stops
 * drawing it. `render` gets the portal's own `h`: draw it with function handlers.
 */
export const Portal = (h: LiveH, render: Render): Content => h.span.attr("hidden", "").onMount(PortalMount({ render })) as unknown as Content;

// ------------------------------------------------------------------ islands

/** A component drawn into an element a plugin made itself, until `dispose`. */
export interface Island<P> {
  /** Draws it with these props from now on. */
  readonly update: (props: P) => void;
  /** Takes it away; the element is left empty. */
  readonly dispose: () => void;
}

/**
 * Draws `component` with `props` into `element`, which a plugin's own DOM holds (a code block's button, a chart's
 * tooltip), as Solid's `render` did: what it reads it follows, and a part in it follows its replacement. It stays
 * until `dispose`, which its maker calls when the element goes.
 */
export const island = <P>(component: unknown, props: P, element: Element): Island<P> => {
  let root: { readonly setProps: (props: P) => void } | undefined;
  let pending: P | undefined;
  const run = Effect.scoped(
    Effect.gen(function* () {
      const made = yield* BrowserHost.mountEffect(component as never, props as never, element);
      root = made as unknown as { readonly setProps: (props: P) => void };
      if (pending !== undefined) root.setProps(pending);
      return yield* Effect.never;
    }),
  ) as Effect.Effect<never>;
  const fiber = Effect.runFork(run);
  return {
    update: (next) => {
      if (root === undefined) pending = next;
      else root.setProps(next);
    },
    dispose: () => void Effect.runFork(Fiber.interrupt(fiber)),
  };
};

/**
 * Runs `run` once the page has drawn what changed until now: a view draws in a later task than the change it follows,
 * so focus or a scroll that needs the new DOM waits for it. Two animation frames, after which the draw has
 * committed and painted; where there are no frames (a test's DOM), two tasks.
 */
export const afterDraw = (run: () => void): void => {
  const frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (next: () => void) => setTimeout(next, 0);
  frame(() => frame(() => run()));
};

// ------------------------------------------------------------------ text fields

/**
 * What a text field shows: `.prop(textValue, fieldText(text))` instead of `.prop("value", text)`. Effect UI holds a `value`
 * it is given against the field, writing it back after each event, and a view that follows an atom draws its new text
 * a few tasks after the keystroke: fast typing would be written over with what was drawn before. This leaves the field
 * to the person. A draw of what the field itself reported (a keystroke drawn back late, in the order typed) is not
 * written back; any other text (a clear after sending, a value picked elsewhere) is, and a draw that matched an older
 * keystroke and is followed by nothing heals the field to it. `fieldText` wraps the text anew on every draw, so the field
 * hears each one, as Effect UI sets a property only when it changes.
 */
export const textValue = "lemmaTextValue";

/** The text a field shows, as `textValue` takes it: one object per draw. */
export const fieldText = (text: string | undefined | null): { readonly text: string } => ({ text: text ?? "" });

/** How long a field waits, after a draw that matched an older keystroke, for the draws that follow it, before it heals. */
const HEAL_MS = 250;

interface Typed {
  /** What it reported as typed, oldest first, not yet drawn back. */
  readonly echoes: string[];
  /** The last text drawn back that was one of them: drawn again, it is still that keystroke. */
  last: string | undefined;
  /** The text the last draw gave it, and a count of draws and of keystrokes, which a heal checks have not moved. */
  wanted: string;
  draws: number;
  inputs: number;
}

const typed = new WeakMap<HTMLInputElement | HTMLTextAreaElement, Typed>();

const heard = (event: Event) => {
  const element = event.currentTarget as HTMLInputElement | HTMLTextAreaElement;
  const state = typed.get(element);
  if (state === undefined) return;
  state.inputs++;
  state.echoes.push(element.value);
  if (state.echoes.length > 64) state.echoes.splice(0, state.echoes.length - 64);
};

const write = (element: HTMLInputElement | HTMLTextAreaElement, state: Typed, text: string) => {
  state.echoes.length = 0;
  state.last = undefined;
  if (element.value !== text) element.value = text;
};

if (typeof HTMLInputElement !== "undefined") {
  for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype]) {
    Object.defineProperty(proto, textValue, {
      configurable: true,
      set(this: HTMLInputElement | HTMLTextAreaElement, next: unknown) {
        const text =
          typeof next === "object" && next !== null ? (next as { readonly text: string }).text : next === undefined || next === null ? "" : String(next);
        let state = typed.get(this);
        if (state === undefined) {
          typed.set(this, (state = { echoes: [], last: undefined, wanted: text, draws: 0, inputs: 0 }));
          this.addEventListener("input", heard);
        }
        state.wanted = text;
        const draw = ++state.draws;
        // The keystroke drawn last, drawn again (a draw for something else): still the person's.
        if (text === state.last && state.echoes.length > 0) return;
        // A keystroke drawn back, in the order typed: the field has it, or newer.
        const at = state.echoes.indexOf(text);
        if (at < 0) {
          write(this, state, text);
          return;
        }
        state.echoes.splice(0, at + 1);
        state.last = text;
        if (state.echoes.length === 0 || this.value === text) return;
        // Newer keystrokes wait to be drawn. Should no draw or keystroke follow, this text was the page's own (a
        // restore that happens to match what was typed before): the field takes it, so it and the page agree.
        const inputs = state.inputs;
        const heal = (element: HTMLInputElement | HTMLTextAreaElement) => {
          const now = typed.get(element);
          if (now === undefined || now.draws !== draw || now.inputs !== inputs || element.value === now.wanted) return;
          write(element, now, now.wanted);
        };
        setTimeout(heal, HEAL_MS, this);
      },
      get(this: HTMLInputElement | HTMLTextAreaElement) {
        return this.value;
      },
    });
  }
}
