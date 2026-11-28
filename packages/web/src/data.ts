/**
 * Reads and actions: what a contract declares once, by name and Schema, for views to read through Effect UI's queries
 * (`h.queries`) and issue as its Commands (`$.run`), and what the plugin that draws them serves from the services it
 * requires (`serve`, `perform`), provided at the component it mounts (`provide`).
 *
 * The state stays in the plugin that owns it: a read is a second way to reach an accessor it hands out, so a view, a
 * `when`, and an action handler see the same value. Everything under the component that `provide` wraps shares one
 * source per read and key, slot items another plugin draws there included. A replaced provider restarts the plugins
 * that require it, as any other service's replacement does, and they provide again.
 */
import { Command, Component, Query } from "@effect/ui";
import { Cause, Effect, Layer, Queue, Stream } from "effect";
import type { Schema } from "effect";
import { currentOwner, effect, root } from "./reactive.ts";
import type { Accessor } from "./reactive.ts";

type Fields = { readonly [name: string]: Schema.Top };

/** A read's declaration: its name (`<domain>/<Name>`), the args it is keyed by, and what it answers. */
export interface ReadOptions<Args extends Fields, Success extends Schema.Top> {
  readonly args?: Args;
  readonly success: Success;
}

/**
 * Declares a read, a stream query whose entry follows an accessor: each change of what it answers for its args is the
 * entry's value. One nothing watches closes at once, as the accessor it follows costs nothing to reopen.
 */
export const read = <const Args extends Fields = {}, Success extends Schema.Top = Schema.Top>(name: string, options: ReadOptions<Args, Success>) =>
  Query.StreamService<unknown>()(name, { ...options, idleTimeToLive: 0 } as never) as unknown as Read<Schema.Struct.Type<Args>, Success["Type"]>;

/** A read, as `read` declares it: its `toLayer` serves it, and a component's `queries` reads it. */
export interface Read<Args, A> {
  readonly key: string;
  readonly toLayer: (build: (args: Args) => Stream.Stream<A>) => Layer.Layer<never>;
}

/**
 * The values `read` takes, the one now and each change after, as a stream: a value equal to the last (`Object.is`) is
 * not sent again. `read` throwing is the fault of the plugin whose setup is running (`onError`).
 */
export const changes = <A>(read: Accessor<A>, onError?: (error: unknown) => void): Stream.Stream<A> =>
  Stream.callback<A>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        root((dispose) => {
          let last: { readonly value: A } | undefined;
          effect(() => {
            const value = read();
            if (last !== undefined && Object.is(last.value, value)) return;
            last = { value };
            Queue.offerUnsafe(queue, value);
          });
          return dispose;
        }, onError),
      ),
      (dispose) => Effect.sync(dispose),
    ),
  );

/**
 * Serves `query` from an accessor of what it answers for its args: what the plugin requires hands one out. Called in a
 * plugin's setup, an accessor that throws is that plugin's fault.
 */
export const serve = <Args, A>(query: Read<Args, A>, from: (args: Args) => Accessor<A>): Layer.Layer<never> => {
  const onError = currentOwner()?.onError;
  return query.toLayer((args) => changes(from(args), onError));
};

/** Declares an action, a Command a view issues with `$.run(Action.make(args))`, which answers nothing. */
export const action = <const Args extends Fields = {}>(name: string, options: { readonly args?: Args } = {}) =>
  Command.Service<unknown>()(name, options as never) as unknown as Action<Schema.Struct.Type<Args>>;

/** An action, as `action` declares it. */
export interface Action<Args> {
  readonly key: string;
  readonly make: (args: Args) => Command.Command<Component.Noop>;
  readonly toLayer: (build: (args: Args) => Effect.Effect<Component.Noop>) => Layer.Layer<never>;
}

/**
 * Performs `action` with `run`: pass the plugin's own `plugin.action(name, fn)`, which runs `fn` as the plugin's work,
 * names its faults, and does nothing once the plugin is stopping. Anything else `run` throws or fails with is the fault
 * of the plugin whose setup called this, and the view that issued the action stays. Its instance going interrupts it,
 * which is no fault.
 */
export const perform = <Args>(action: Action<Args>, run: (args: Args) => void | Promise<unknown> | Effect.Effect<unknown, unknown>): Layer.Layer<never> => {
  const onError = currentOwner()?.onError;
  return action.toLayer((args) =>
    Effect.suspend(() => {
      const ran = run(args);
      return Effect.isEffect(ran) ? ran : ran instanceof Promise ? Effect.promise(() => ran) : Effect.void;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          if (Cause.hasInterruptsOnly(cause)) return;
          const error = Cause.squash(cause);
          if (onError === undefined) throw error;
          onError(error);
        }),
      ),
      Effect.as(Component.noop),
    ),
  );
};

/** `component` with what `layers` serve, for it and everything under it. */
export const provide = <C>(component: C, ...layers: readonly Layer.Layer<never>[]): C =>
  (component as { pipe: (f: unknown) => C }).pipe(Component.provide(Layer.mergeAll(...(layers as [Layer.Layer<never>]))));
