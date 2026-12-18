/**
 * Actions: what a view issues as an Effect UI Command (`run(Action.make(args))`), declared once by name and Schema,
 * performed by the plugin that draws the view from the services it requires (`perform`), and provided at the component
 * it mounts (`provide`). A Story or Scene test checks what a view issues as data, with no provider.
 *
 * Reads (Effect UI queries served from a plugin's accessors) were tried, measured, and left out, as no faster than
 * the accessors they followed: a streamed step drew at the same pace through one, and a keyed read of a shared map
 * spared every row's draw but took the same time an event, since a view that draws the same again patches nothing.
 * A view reads a plugin's state through its accessors.
 */
import { Command, Component } from "@effect/ui";
import { Cause, Effect, Layer } from "effect";
import type { Schema } from "effect";
import { currentOwner } from "./reactive.ts";

type Fields = { readonly [name: string]: Schema.Top };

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
