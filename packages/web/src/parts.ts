import type { View } from "@effect/ui";
import { First } from "./draw.ts";
import type { Drawing } from "./draw.ts";
import { highlight } from "./match.ts";
import type { Part } from "./slots.ts";

/**
 * How plugins draw parts (see `definePart`). Each renders whatever currently fills its part, so replacing a part
 * changes it everywhere at once, and a part that nothing fills renders its plain fallback, or nothing when it
 * declares none.
 */

export { Contained, Each, First, Isolated, currentSlots, providePageSlots } from "./draw.ts";
export type { Drawing, SlotContent } from "./draw.ts";

/** `text` with the characters at `matches` (a search's hits) marked. */
export function Highlighted(h: any, options: { readonly text: string; readonly matches: readonly number[] }): View.Children<any, never> {
  return highlight(options.text, options.matches).map((part) => (part.hit ? h.mark(part.text) : part.text));
}

/**
 * A view function that draws `part`'s current provider with `props`: its default when a replacement throws, its
 * fallback when nothing provides it. Content in the props (`children`, a `title`: `Content`, written with the
 * caller's `h`) is drawn where the provider places it; its handlers are the caller's functions. A render prop (a
 * menu's items, given its `close`) takes the provider's `h` as its first argument.
 */
export const partView =
  <P extends Record<string, any>>(part: Part<P>) =>
  (h: any, props: P = {} as P, options: { readonly key?: string } = {}): Drawing | string =>
    First(h, { slot: part, props, ...(options.key === undefined ? {} : { key: options.key }) });
