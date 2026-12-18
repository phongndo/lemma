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

/** An attach made before the drag and drop has loaded, made once it has. */
interface Waiting {
  readonly attach: (sorter: Sorter) => () => void;
  detach?: () => void;
}

/**
 * Where the drag and drop's load is. `Loading` holds what attached meanwhile, each until it detaches. A load that failed
 * (`Failed`) or a list that went first (`Destroyed`) attaches nothing more.
 */
type Load =
  | { readonly _tag: "Loading"; readonly waiting: Set<Waiting> }
  | { readonly _tag: "Ready"; readonly sorter: Sorter }
  | { readonly _tag: "Failed" }
  | { readonly _tag: "Destroyed" };

/**
 * The list's drag and drop (`sortable-dnd.ts`), loaded apart from the page's first script: dnd-kit is a sixth of what
 * the first paint would load, and no drag starts before it. The load starts at once; what is attached before it lands
 * waits for it, in order, and what is detached first never attaches. A load that fails leaves the list without drag
 * and drop, reported as the plugin's fault. `load` is for tests.
 */
export const createSorter = (
  handlers: () => SortHandlers,
  load: () => Promise<{ readonly createDndSorter: (handlers: () => SortHandlers) => Sorter }> = () => import("./sortable-dnd.ts"),
): Sorter => {
  let state: Load = { _tag: "Loading", waiting: new Set() };
  const onError = currentOwner()?.onError ?? ((error: unknown) => console.error("lemma web: the sidebar's drag and drop failed to load", error));
  load().then(
    ({ createDndSorter }) => {
      if (state._tag !== "Loading") return;
      const { waiting } = state;
      const sorter = createDndSorter(handlers);
      state = { _tag: "Ready", sorter };
      for (const entry of waiting) entry.detach = entry.attach(sorter);
      waiting.clear();
    },
    (error: unknown) => {
      if (state._tag !== "Loading") return;
      state = { _tag: "Failed" };
      onError(error);
    },
  );
  const later =
    <A extends unknown[]>(attach: (sorter: Sorter, ...args: A) => (element: HTMLElement) => () => void) =>
    (...args: A) =>
    (element: HTMLElement): (() => void) => {
      switch (state._tag) {
        case "Ready":
          return attach(state.sorter, ...args)(element);
        case "Failed":
        case "Destroyed":
          return () => {};
        case "Loading": {
          const { waiting } = state;
          const entry: Waiting = { attach: (loaded) => attach(loaded, ...args)(element) };
          waiting.add(entry);
          return () => {
            waiting.delete(entry);
            entry.detach?.();
          };
        }
      }
    };
  return {
    item: later((loaded, id: string, head: boolean) => loaded.item(id, head)),
    zone: later((loaded, id: string) => loaded.zone(id)),
    list: later((loaded) => loaded.list)(),
    destroy: () => {
      if (state._tag === "Ready") state.sorter.destroy();
      state = { _tag: "Destroyed" };
    },
  };
};
