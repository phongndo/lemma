import { get, set, state, view } from "@lemma/web";
import type { Content, SlotComponent } from "@lemma/web";

type Views = typeof import("./views.ts");
type PropsOf<V> = V extends (h: any, options: { readonly props: infer P }) => unknown ? P : never;

/** The views' module once it has loaded, or what its load threw. */
const loaded = state<{ readonly views?: Views; readonly error?: unknown }>({});
let loading: Promise<void> | undefined;
const load = () =>
  (loading ??= import("./views.ts").then(
    (views) => set(loaded, { views }),
    (error: unknown) => set(loaded, { error }),
  ));

/**
 * A panel of the devtools' own: its view (`views.ts`) with `props`, its code loaded the first time the devtools draw
 * one of their own panels. The views are most of the devtools' code, and most pages never open them. What a panel
 * records while the devtools are shut (the host's events, the channels) and its `snapshot` stay with the page. It draws
 * nothing while the code loads, and a load that fails throws where the panel is drawn, as the plugin's fault.
 */
export const panelOf = <K extends keyof Views>(name: K, props: PropsOf<Views[K]>): SlotComponent =>
  view(`Devtools:${name}`, (h) => {
    const { views, error } = get(loaded);
    if (error !== undefined) throw error;
    if (views === undefined) {
      void load();
      return null;
    }
    return (views[name] as unknown as (h: unknown, options: { readonly props: unknown }) => Content)(h, { props });
  });
