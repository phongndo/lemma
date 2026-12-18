import type { Toast } from "@lemma/web";

/** How long a message shows, by level, unless it carries links to act on: those stay until dismissed. */
export const SHOWS_FOR: Readonly<Record<Toast["level"], number>> = { error: 12_000, warning: 8_000, info: 5_000 };

/**
 * Where a message's time is. Only one `counting` has a timer to cancel.
 *
 * - `counting`: dismissed when its time is up, counted from when it was first seen or last let go.
 * - `held`: the pointer or keyboard focus is on it, and its time waits.
 * - `kept`: it has links to act on, and stays until dismissed.
 */
type Life = { readonly kind: "counting"; readonly cancel: () => void } | { readonly kind: "held" } | { readonly kind: "kept" };

export interface Lifetimes {
  /**
   * Takes the messages there are (`all`) and those drawn in the corner (`drawn`). A message new to it starts its
   * time, and one gone loses its timer. A held message no longer drawn (a view claimed it with the pointer on it) is let
   * go: its element went without a `pointerleave` to say so.
   */
  readonly sync: (all: readonly Toast[], drawn: readonly Toast[]) => void;
  /** The pointer or focus came onto `item` (`holding`) or left it. */
  readonly hold: (item: Toast, holding: boolean) => void;
}

/**
 * How long each message stays. `after` starts a timer and returns its cancel (the plugin's `after`); `dismiss` ends a
 * message whose time is up.
 */
export const createLifetimes = (after: (ms: number, run: () => void) => () => void, dismiss: (id: number) => void): Lifetimes => {
  const lives = new Map<number, Life>();
  const keeps = (item: Toast) => (item.links?.length ?? 0) > 0;
  const count = (item: Toast) =>
    lives.set(item.id, keeps(item) ? { kind: "kept" } : { kind: "counting", cancel: after(SHOWS_FOR[item.level], () => dismiss(item.id)) });
  return {
    sync: (all, drawn) => {
      const ids = new Set(all.map((item) => item.id));
      for (const [id, life] of lives) {
        if (ids.has(id)) continue;
        if (life.kind === "counting") life.cancel();
        lives.delete(id);
      }
      const shown = new Set(drawn.map((item) => item.id));
      for (const item of all) {
        const life = lives.get(item.id);
        if (life === undefined || (life.kind === "held" && !shown.has(item.id))) count(item);
      }
    },
    hold: (item, holding) => {
      const life = lives.get(item.id);
      if (keeps(item) || life?.kind === "kept") return;
      if (holding) {
        if (life?.kind === "counting") life.cancel();
        lives.set(item.id, { kind: "held" });
      } else if (life?.kind === "held") count(item);
    },
  };
};
