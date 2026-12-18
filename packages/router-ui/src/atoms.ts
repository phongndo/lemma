import { batch, pageState, registry, set, state } from "@lemma/web/reactive";
import type { Readable, State } from "@lemma/web/reactive";
import type { AnyRoute, HistoryLocation, Match, ParamsOf, RouteEntry, Router, SearchOf } from "@lemma/router";

/** A router's state as atoms of the page's one registry. */
export interface RouteAtoms<E extends RouteEntry> {
  /** What the location shows; changes on every navigation and whenever entries come or go. */
  readonly match: Readable<Match<E>>;
  /** The location; changes when the address or the history entry does. */
  readonly location: Readable<HistoryLocation>;
  /** `route`'s params and search while the location is that route, else undefined: an atom of its own, which changes only when that route's match does. */
  readonly matchOf: <R extends AnyRoute>(route: R) => Readable<{ readonly params: ParamsOf<R>; readonly search: SearchOf<R> } | undefined>;
  /** Stops following the router. */
  readonly dispose: () => void;
}

type Found = { readonly params: unknown; readonly search: unknown; readonly href: string } | undefined;

const foundIn = (match: Match<RouteEntry>, id: string): Found =>
  match.status !== "unmatched" && match.route.id === id ? { params: match.params, search: match.search, href: match.location.href } : undefined;
/** One route's match is the same while the address is: its params and search come from it. */
const sameFound = (a: Found, b: Found) => a === b || (a !== undefined && b !== undefined && a.href === b.href);

/**
 * Follows a router with atoms. Each route read through `matchOf` gets an atom of its own, so a view reading its route
 * does not draw again when another route is navigated to.
 */
export const createRouteAtoms = <E extends RouteEntry>(router: Pick<Router<E>, "match" | "location" | "subscribe">): RouteAtoms<E> => {
  const match = state(router.match(), { equals: false });
  const location = state(router.location(), { equals: (a, b) => a.key === b.key && a.href === b.href });
  const routes = new Map<string, State<Found>>();
  const dispose = router.subscribe((next) =>
    batch(() => {
      set(match, () => next);
      set(location, next.location);
      for (const [id, found] of routes) set(found, foundIn(next, id));
    }),
  );
  const atomOf = (id: string) => {
    let found = routes.get(id);
    if (found === undefined) {
      // The page's: made by whichever view first asks about the route, and kept for every one after it.
      found = pageState<Found>(foundIn(registry.get(match) as Match<RouteEntry>, id), { equals: sameFound });
      routes.set(id, found);
    }
    return found;
  };
  return {
    match,
    location,
    matchOf: <R extends AnyRoute>(route: R) =>
      atomOf(route.id) as unknown as Readable<{ readonly params: ParamsOf<R>; readonly search: SearchOf<R> } | undefined>,
    dispose,
  };
};
