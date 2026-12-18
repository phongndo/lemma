import { currentOwner, get, peek, set, stateOf } from "@lemma/web";
import type { Accessor, Setter } from "@lemma/web";

/**
 * A signal of the owner running now: a composer instance's (`owned`), or the plugin's in its setup. It goes when its
 * owner ends, where a `signal` would last as long as the page.
 */
export function own<T>(): [Accessor<T | undefined>, Setter<T | undefined>];
export function own<T>(initial: T): [Accessor<T>, Setter<T>];
export function own<T>(initial?: T): [Accessor<T>, Setter<T>] {
  const atom = stateOf(currentOwner()!, initial as T);
  return [
    () => get(atom),
    (next) => {
      set(atom, next);
      return peek(atom);
    },
  ];
}
