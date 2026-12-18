import type { View } from "@effect/ui";
import { get, local, set, view } from "@lemma/web";
import type { Accessor, LiveH, SlotComponent } from "@lemma/web";
import type { Match as RouteMatch, RouteEntry } from "@lemma/router";
import { Cause } from "effect";

/** An entry that shows a component: what the outlet renders. */
export interface ComponentEntry extends RouteEntry {
  readonly component: SlotComponent;
}

/** A page that threw while rendering. */
export interface RouteFailure<E extends ComponentEntry> {
  readonly error: unknown;
  /** The entry shown when it failed. */
  readonly entry: E;
  /** Renders the page again. */
  readonly retry: () => void;
}

export interface RouteOutletProps<E extends ComponentEntry> {
  readonly match: Accessor<RouteMatch<E>>;
  /** A known route with nothing registered at it (whatever provides its page is gone). Default: nothing. */
  readonly unavailable?: (h: LiveH, match: Extract<RouteMatch<E>, { readonly status: "unavailable" }>) => View.Input<any, never>;
  /** An address no route names. Default: nothing. */
  readonly unmatched?: (h: LiveH, match: Extract<RouteMatch<E>, { readonly status: "unmatched" }>) => View.Input<any, never>;
  /** A page that threw. Default: a short alert with the error. */
  readonly failed?: (h: LiveH, failure: RouteFailure<E>) => View.Input<any, never>;
}

const keys = new WeakMap<object, number>();
let next = 0;
const keyOf = (component: object) => {
  let found = keys.get(component);
  if (found === undefined) keys.set(component, (found = next++));
  return found;
};

/**
 * Renders what the location shows. Entries sharing a component share one instance across their routes (no remount
 * moving between them). A page that throws fails alone, inside the outlet, and is tried again on retry or the next
 * navigation.
 */
export const RouteOutlet = view<RouteOutletProps<ComponentEntry>>("RouteOutlet", (h, props, instance) => {
  const match = props.match();
  /** Bumped to draw a failed page afresh: on retry, and on the next address after it failed. */
  const attempt = local(instance, "attempt", 0);
  const failedAt = local<string | undefined>(instance, "failedAt", undefined);
  if (match.status === "matched") {
    if (get(failedAt) !== undefined && get(failedAt) !== match.location.href) {
      set(failedAt, undefined);
      set(attempt, (n) => n + 1);
    }
    const entry = match.entry;
    const retry = () => {
      set(failedAt, undefined);
      set(attempt, (n) => n + 1);
    };
    return (entry.component as unknown as (h: unknown, options: object) => View.Content<any, never>)(h, {
      key: `${keyOf(entry.component)}.${get(attempt)}`,
      onFailure: () => {
        queueMicrotask(() => set(failedAt, match.location.href));
        return undefined;
      },
      fallback: (result: { readonly _tag: string; readonly cause?: Cause.Cause<unknown> }) => {
        if (result._tag !== "Failure" || result.cause === undefined) return null;
        const error = Cause.squash(result.cause);
        const failure: RouteFailure<ComponentEntry> = { error, entry, retry };
        return (
          props.failed?.(h, failure) ??
          h.div
            .attr("role", "alert")
            .children(
              `This page failed: ${error instanceof Error ? error.message : String(error)} `,
              h.button.on("click", () => (retry(), undefined)).children("Try again"),
            )
        );
      },
    });
  }
  if (match.status === "unavailable") return props.unavailable?.(h, match) ?? null;
  return props.unmatched?.(h, match) ?? null;
});
