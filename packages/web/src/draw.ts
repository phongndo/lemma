import { Component } from "@effect/ui";
import type { View } from "@effect/ui";
import { Cause } from "effect";
import { fallbackOf } from "./slots.ts";
import type { Region, Slot, SlotComponent, SlotItem, SlotsService } from "./slots.ts";

/*
 * Drawing what slots hold. Everything a slot item brings is drawn contained:
 * a throw while it draws is reported as a fault of the plugin that added it
 * (`Slots.fail`), which leaves the slot's views, so a region shows its next
 * item, a part its default, and a list closes up, while the rest of the page
 * keeps drawing and updating. Plugins draw slot items through these, never by
 * calling an item's component themselves.
 *
 * Each is a view function: it takes the drawing component's `h`, and what it
 * reads of the slots (with `get`) is followed by that component, so draw it
 * from a live one (`view`, or `live.track`).
 */

/** Any view builder: what each of these takes and hands to the components it draws. */
type H = any;

let pageSlots: SlotsService | undefined;

/** The page's slots, for whatever draws: the boot sets them once its core has started. */
export const providePageSlots = (slots: SlotsService | undefined): void => {
  pageSlots = slots;
};
/** The page's slots, once the boot has set them. */
export const currentSlots = (): SlotsService | undefined => pageSlots;

/**
 * A child's key: one for each item and component, so the same item drawn again keeps its instance, and an item a
 * restarted plugin adds again (a new object) mounts fresh, as does a component that changes.
 */
const keys = new WeakMap<object, number>();
let nextKey = 0;
const keyOf = (target: object): number => {
  let found = keys.get(target);
  if (found === undefined) {
    found = nextKey++;
    keys.set(target, found);
  }
  return found;
};
/**
 * The same thing drawn twice in one view (two icons) needs two keys. `h` is new on every draw of every instance, so
 * counting what one `h` has drawn numbers each occurrence the same way each time the view draws in the same order.
 */
const drawn = new WeakMap<object, { readonly by: string; readonly counts: Map<string, number> }>();
/**
 * A short, fixed-length name for a drawing instance's path. A child's path holds its key, so a key that held its
 * drawer's whole path would grow with every level, escaped again at each: 24,000 characters deep in a thread.
 */
const shortName = (path: string): string => {
  // cyrb53: 53 bits, so two drawers placing content in one parent never share one.
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
};
const occurrence = (h: object, key: string): string => {
  let seen = drawn.get(h);
  if (seen === undefined) {
    // Content one instance hands another (a popover's trigger) is placed among the other's own children: the drawing
    // instance's name keeps their keys apart.
    const by = typeof (h as { id?: unknown }).id === "function" ? shortName((h as { id: (name: string) => string }).id("drawn")) : "";
    drawn.set(h, (seen = { by, counts: new Map() }));
  }
  const n = seen.counts.get(key) ?? 0;
  seen.counts.set(key, n + 1);
  return `${seen.by}/${n === 0 ? key : `${key}#${n}`}`;
};
const childKey = (item: object, component: object) => `${keyOf(item)}.${keyOf(component)}`;

/** What a caller hands a part or a region item, besides props: content for its named slots (its `children`). */
export type SlotContent = { readonly [name: string]: View.Input<any> };

interface Drawn<P> {
  readonly props?: P;
  /**
   * Tells this drawing apart from others of the same item in one view, where their order may change (a list's rows).
   * It goes beside the item's own key, so each item `Each` draws keeps its own instance.
   */
  readonly key?: string;
  /** Content for the component's slots, written with the caller's `h`: its handlers and children are the caller's. */
  readonly slots?: SlotContent;
}

/** One drawn thing: a component's child, or nothing. */
export type Drawing = View.Content<any, never> | null;

const call = (
  h: H,
  component: SlotComponent,
  key: string,
  given: Drawn<unknown>,
  onFailure: (error: unknown) => void,
  fallback: () => View.Input<any>,
): Drawing =>
  (component as unknown as (h: H, options: object) => Drawing)(h, {
    key: occurrence(h, given.key === undefined ? key : `${given.key}:${key}`),
    ...(given.props === undefined ? {} : { props: given.props }),
    ...(given.slots === undefined ? {} : { slots: given.slots }),
    onFailure: (failure: { readonly cause: Cause.Cause<unknown> }) => {
      onFailure(Cause.squash(failure.cause));
      return undefined;
    },
    fallback,
  });

/**
 * `component` (an item's, or a piece of one: its icon, its intro) with `props`, drawn for `item` of `slot`,
 * contained: a throw while it draws is the fault of the plugin that added `item`.
 */
export function Contained<P extends Record<string, any>>(
  h: H,
  options: Drawn<P> & { readonly slot: Slot<any>; readonly item: SlotItem<any>; readonly component: SlotComponent<P> | undefined },
): Drawing {
  const { component, slot, item } = options;
  if (component === undefined) return null;
  if (!Component.isComponent(component)) {
    // A plain function (a component for another framework) would break the view that draws it: it is its plugin's fault.
    queueMicrotask(() => pageSlots?.fail(slot, item, new Error(`${slot.name} "${item.id}" is not a component: make it with view() from @lemma/web`)));
    return null;
  }
  return call(
    h,
    component,
    childKey(item, component),
    options,
    (error) =>
      // After this draw: the item leaving changes what the slot's readers draw.
      queueMicrotask(() => {
        if (pageSlots === undefined) console.error(`lemma web: an item of ${slot.name} failed`, error);
        else pageSlots.fail(slot, item, error);
      }),
    () => null,
  );
}

/**
 * `component` with `props`, or nothing when it throws (logged): for a component handed over as data, such as a
 * completion's icon, whose throw must not count against whoever draws it.
 */
export function Isolated<P extends Record<string, any>>(h: H, options: Drawn<P> & { readonly component: SlotComponent<P> | undefined }): Drawing {
  const { component } = options;
  if (component === undefined) return null;
  if (!Component.isComponent(component)) {
    console.error("lemma web: a component handed to another plugin is not one (make it with view() from @lemma/web)", component);
    return null;
  }
  return call(
    h,
    component,
    `isolated.${keyOf(component)}`,
    options,
    (error) => console.error("lemma web: a component handed to another plugin failed", error),
    () => null,
  );
}

/** The props a region's components take. */
type PropsOf<T> = T extends Region<infer P> ? P : never;

/** Every item of a list of components, in order, each contained; `filter` picks some. */
export function Each<T extends Region<any>>(
  h: H,
  options: Drawn<PropsOf<T>> & { readonly slot: Slot<T>; readonly filter?: (item: SlotItem<T>) => boolean },
): View.Children<any, never> {
  const items = (pageSlots?.list(options.slot) ?? []).filter((item) => options.filter?.(item) ?? true);
  return items.map((item) => Contained(h, { ...options, item, component: item.component }));
}

/**
 * The first working item of a region (or part), contained: when it throws, the next one shows. When none does,
 * `fallback`, else a part's own (`definePart`), isolated: it belongs to the part's declaration, not to whoever draws it.
 */
export function First<T extends Region<any>>(
  h: H,
  options: Drawn<PropsOf<T>> & { readonly slot: Slot<T>; readonly fallback?: () => Drawing | string },
): Drawing | string {
  const item = pageSlots?.first(options.slot);
  if (item !== undefined) return Contained(h, { ...options, item, component: item.component });
  if (options.fallback !== undefined) return options.fallback();
  const declared = fallbackOf(options.slot);
  return declared === undefined ? null : Isolated(h, { ...options, component: declared });
}
