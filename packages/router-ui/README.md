# @lemma/router-ui

Effect UI bindings for [`@lemma/router`](../router/README.md): its state as
atoms of the page's registry, and an outlet that renders the matched page.

```ts
import { createBrowserHistory, createRouter, interceptLinks } from "@lemma/router";
import { createRouteAtoms, RouteOutlet } from "@lemma/router-ui";

const router = createRouter<{ route: AnyRoute; component: SlotComponent }>({ history: createBrowserHistory() });
router.setEntries([{ route: User, component: UserPage }]);
interceptLinks(router);
const atoms = createRouteAtoms(router);

// In UserPage's view: draws again only when the User route's match changes.
const user = get(atoms.matchOf(User))?.params.id;

RouteOutlet(h, {
  props: {
    match: () => get(atoms.match),
    unavailable: (h, match) => h.p(`${match.route.id} is not available`),
    unmatched: (h, match) => h.p(`Nothing at ${match.location.pathname}`),
    failed: (h, failure) => h.button.on("click", () => (failure.retry(), undefined)).children("Try again"),
  },
});
```

`createRouteAtoms(router)` gives the match and the location as atoms, and
`matchOf(route)` an atom per route: a view that reads one route does not draw
again when another is navigated to.

`RouteOutlet` renders the matched entry's `component`. Entries sharing a
component keep one instance across their routes, so moving between them does
not remount it. A page that throws fails alone, inside the outlet: `failed`
shows it (with the entry that failed), and it is tried again on `retry` or
the next navigation.
