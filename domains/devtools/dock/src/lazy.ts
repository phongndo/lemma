import { lazyViews, view } from "@lemma/web";
import type { Content, SlotComponent } from "@lemma/web";

type Views = typeof import("./views.ts");
type PropsOf<V> = V extends (h: any, options: { readonly props: infer P }) => unknown ? P : never;

/** Makes a panel of the devtools' own: its view (`views.ts`) by name, drawn with `props`. */
export type PanelOf = <K extends keyof Views>(name: K, props: PropsOf<Views[K]>) => SlotComponent;

/**
 * The devtools' own panels, their code (`views.ts`, or what `load` brings) loaded the first time the devtools draw one
 * of them, apart from the page's first script (`lazyViews`). The views are most of the devtools' code, and most pages
 * never open them. What a panel records while the devtools are shut (the host's events, the channels) and its
 * `snapshot` stay with the page. A panel draws nothing while the code loads. Make it in setup: a load that fails is
 * the plugin's fault, and the panel drawn next loads again.
 */
export const panelsOf = (load: () => Promise<Views> = () => import("./views.ts")): PanelOf => {
  const views = lazyViews(load);
  return (name, props) => {
    const Loaded = views(name) as unknown as (h: unknown, options: { readonly props: unknown }) => Content;
    return view(`Devtools:${name}`, (h) => Loaded(h, { props }));
  };
};
