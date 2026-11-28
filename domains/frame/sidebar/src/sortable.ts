import { currentOwner } from "@lemma/web";

/** What the list hears of a drag, read afresh at each event: the handlers of the list's latest draw. */
export interface SortHandlers {
  /** The list's area, which a dragged thread stays inside. */
  readonly list: () => HTMLElement | undefined;
  readonly start: (id: string) => void;
  /** Whether the item `id` is above the dragged thread; undefined for the thread itself, or with no drag. */
  readonly above: (id: string) => boolean | undefined;
  /** What it is dragged onto: an item, itself again, or nothing (`undefined`). */
  readonly over: (id: string | undefined) => void;
  readonly end: (canceled: boolean) => void;
}

/** The list's drag and drop, attached to its elements through `ref`, and ended with `destroy`. */
export interface Sorter {
  /** Makes the list item `element` an item that drags (a thread) or stays (a section's head, `head`). */
  readonly item: (id: string, head: boolean) => (element: HTMLElement) => () => void;
  /** Makes `element` a place to drop a thread (the archived panel). */
  readonly zone: (id: string) => (element: HTMLElement) => () => void;
  /** Follows the items' list as its rows come, go, and move, so each item's place is its index. */
  readonly list: (element: HTMLElement) => () => void;
  readonly destroy: () => void;
}

/**
 * The list's drag and drop (`sortable-dnd.ts`), loaded apart from the page's first script: dnd-kit is a sixth of what
 * the first paint would load, and no drag starts before it. The load starts at once; what is attached before it lands
 * waits for it, in order, and what is detached first never attaches.
 */
export const createSorter = (handlers: () => SortHandlers): Sorter => {
  let sorter: Sorter | undefined;
  let destroyed = false;
  const waiting: { attach: (sorter: Sorter) => () => void; detach?: () => void; gone: boolean }[] = [];
  // A load that fails leaves the list as it is, without drag and drop: the plugin's fault, so it is reported.
  const onError = currentOwner()?.onError ?? ((error: unknown) => console.error("lemma web: the sidebar's drag and drop failed to load", error));
  import("./sortable-dnd.ts").then(({ createDndSorter }) => {
    if (destroyed) return;
    sorter = createDndSorter(handlers);
    for (const entry of waiting.splice(0)) if (!entry.gone) entry.detach = entry.attach(sorter);
  }, onError);
  const later =
    <A extends unknown[]>(attach: (sorter: Sorter, ...args: A) => (element: HTMLElement) => () => void) =>
    (...args: A) =>
    (element: HTMLElement): (() => void) => {
      if (sorter !== undefined) return attach(sorter, ...args)(element);
      const entry: { attach: (sorter: Sorter) => () => void; detach?: () => void; gone: boolean } = {
        attach: (loaded) => attach(loaded, ...args)(element),
        gone: false,
      };
      waiting.push(entry);
      return () => {
        entry.gone = true;
        entry.detach?.();
      };
    };
  return {
    item: later((loaded, id: string, head: boolean) => loaded.item(id, head)),
    zone: later((loaded, id: string) => loaded.zone(id)),
    list: later((loaded) => loaded.list)(),
    destroy: () => {
      destroyed = true;
      sorter?.destroy();
    },
  };
};
