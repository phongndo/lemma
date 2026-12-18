import type { TurnView } from "@lemma/threads";
import { afterDraw, batch, computed, get, onCleanup, peek, set, stateOf, untrack } from "@lemma/web";
import type { Accessor, Owner } from "@lemma/web";
import { anchorAt, createSizes, frameOf, offsetsOf, overscanFor, sameFrame, turnAt } from "./turn-window.ts";
import type { Anchor, Frame, Sizes, Span } from "./turn-window.ts";

/** What the transcript draws (`Frame`), with the turns it was worked out for. */
export interface TurnFrame extends Frame {
  readonly turns: readonly TurnView[];
}

/** Where the view is headed: a place in a turn, or a scroll position (a place saved as one). */
export type Goal = Anchor | { readonly scrollTop: number };

/** How many frames a turn asked for (`whenDrawn`) is waited for. */
const DRAW_FRAMES = 10;

export interface TurnWindowDeps {
  readonly owner: Owner;
  /** The turns of the thread shown. */
  readonly turns: Accessor<readonly TurnView[]>;
  /** The thread shown, whose turns' sizes are kept by their keys. */
  readonly thread: Accessor<string | undefined>;
  /** Whether the view follows the end: the last turns are drawn, wherever the scroller is now. */
  readonly stuck: Accessor<boolean>;
  readonly scroller: () => HTMLElement | undefined;
  readonly content: () => HTMLElement | undefined;
}

/** The turns `turns` has, by key: their indices. */
const indexCache = new WeakMap<readonly TurnView[], Map<string, number>>();
const indicesOf = (turns: readonly TurnView[]) => {
  let found = indexCache.get(turns);
  if (found === undefined) indexCache.set(turns, (found = new Map(turns.map((turn, index) => [turn.key, index]))));
  return found;
};

/**
 * Which turns the chat draws (`frame`): every turn of a short thread, and of a long one those near the view (see
 * `frameOf`), the rest standing in as space of their sizes, each measured as it is drawn (`measure`, a turn's ref)
 * and kept by its thread and key, or estimated. The view's place is read as it scrolls (`track`); a place the view is
 * headed to (`aim`) is drawn before it gets there, and one placed there (`release`) lets the view's place decide
 * again. Where the view goes is the chat view's: this says only what is drawn and where each turn is.
 *
 * The browser's scroll anchoring keeps what shows in place as turns above it are drawn, measured, or left out: the
 * spaces opt out of it (chat.css), so it anchors on a turn.
 */
export function createTurnWindow(deps: TurnWindowDeps, sizes: Sizes = createSizes()) {
  const { owner } = deps;
  /**
   * Where the view is, as a place in the turn at its top: what is drawn stays around that turn when the sizes above it
   * change (a turn measured, the estimate with it), as the browser's scroll anchoring keeps it on screen.
   */
  const view = stateOf<{ readonly place: Anchor | undefined; readonly height: number }>(
    owner,
    { place: undefined, height: typeof innerHeight === "number" ? innerHeight : 800 },
    {
      equals: (a, b) => a.place?.key === b.place?.key && Math.abs((a.place?.offset ?? 0) - (b.place?.offset ?? 0)) < 1 && Math.abs(a.height - b.height) < 1,
    },
  );
  /** Bumped when a measured size changes, a frame after it was measured (`applySoon`): the layout is worked out again. */
  const version = stateOf(owner, 0);
  /** Bumped when only the running last turn's size changed: the layout's end is moved in place (`extend`). */
  const grew = stateOf(owner, 0);
  const goal = stateOf<Goal | undefined>(owner, undefined);
  /** The turn holding the focus, which stays drawn wherever the view goes. */
  const focused = stateOf<string | undefined>(owner, undefined);
  /** Where the transcript starts in what the scroller scrolls, as `scrollTop` counts, as last read. */
  let transcriptTop = 0;

  const transcript = () => deps.content()?.querySelector<HTMLElement>(":scope > .transcript") ?? undefined;
  const turnElement = (key: string): HTMLElement | undefined =>
    transcript()?.querySelector<HTMLElement>(`:scope > .turn[data-turn="${CSS.escape(key)}"]`) ?? undefined;

  let laid: { readonly turns: readonly TurnView[]; readonly version: number; readonly thread: string | undefined; readonly offsets: Float64Array } | undefined;
  /** Where each turn starts, from the transcript's top: worked out again when the turns, the thread, or a size changes. */
  const layout = () => {
    const turns = deps.turns();
    const thread = deps.thread();
    const at = get(version);
    if (laid !== undefined && laid.turns === turns && laid.version === at && laid.thread === thread) return laid;
    const estimate = sizes.estimate(thread);
    const offsets = offsetsOf(
      turns.map((turn) => turn.key),
      (key) => (thread === undefined ? undefined : sizes.get(thread, key)),
      estimate,
    );
    laid = { turns, version: at, thread, offsets };
    return laid;
  };

  /** The turns a selection in the transcript spans, which stay drawn while it lasts. */
  const selected = (index: Map<string, number>): Span[] => {
    const selection = typeof document === "undefined" ? null : document.getSelection();
    const content = deps.content();
    if (selection === null || selection.isCollapsed || content === undefined) return [];
    const at = (node: Node | null) => {
      const element = node === null ? null : node instanceof Element ? node : node.parentElement;
      const turn = element?.closest<HTMLElement>(".transcript > .turn");
      const key = turn !== null && turn !== undefined && content.contains(turn) ? turn.dataset.turn : undefined;
      return key === undefined ? undefined : index.get(key);
    };
    const ends = [at(selection.anchorNode), at(selection.focusNode)].filter((end) => end !== undefined);
    return ends.length === 0 ? [] : [{ start: Math.min(...ends), end: Math.max(...ends) + 1 }];
  };

  /**
   * Moves where the laid out thread ends to where its last turn, running, ends now: what working the layout out again
   * would give, as only that turn's size changed and the estimate leaves it out. False when the layout is not the
   * current one, which is then worked out again.
   */
  const extend = (): boolean => {
    const turns = untrack(deps.turns);
    const thread = untrack(deps.thread);
    const last = turns.at(-1);
    if (laid === undefined || laid.turns !== turns || laid.thread !== thread || laid.version !== peek(version)) return false;
    const size = last === undefined || thread === undefined ? undefined : sizes.get(thread, last.key);
    if (size === undefined) return false;
    laid.offsets[turns.length] = laid.offsets[turns.length - 1]! + size;
    return true;
  };

  const frame = computed(
    (): TurnFrame => {
      get(grew);
      const { turns, offsets } = layout();
      const index = indicesOf(turns);
      const now = get(view);
      const headed = get(goal);
      /** Where a place is, from the transcript's top, as the sizes say: the view's top, or where it is headed. */
      const topOf = (place: Anchor | undefined) => {
        const at = place === undefined ? undefined : index.get(place.key);
        return at === undefined ? undefined : offsets[at]! + place!.offset;
      };
      let top: number;
      if (headed !== undefined && "key" in headed) top = topOf(headed) ?? topOf(now.place) ?? 0;
      else if (headed !== undefined) top = headed.scrollTop - transcriptTop;
      else if (deps.stuck()) top = offsets[turns.length]! - now.height;
      else top = topOf(now.place) ?? 0;
      const pinned: Span[] = untrack(() => selected(index));
      const focus = get(focused);
      const holding = focus === undefined ? undefined : index.get(focus);
      if (holding !== undefined) pinned.push({ start: holding, end: holding + 1 });
      return { turns, ...frameOf(offsets, { top, height: now.height }, overscanFor(now.height), pinned) };
    },
    { equals: (a, b) => a.turns === b.turns && sameFrame(a, b) },
  );

  /** The place at `top` (px from the page's top, as boxes count) in the turn drawn there, if one is. */
  const placeAt = (list: HTMLElement, top: number): Anchor | undefined => {
    for (const element of list.querySelectorAll<HTMLElement>(":scope > .turn")) {
      const box = element.getBoundingClientRect();
      if (box.bottom > top && element.dataset.turn !== undefined) return box.top <= top ? { key: element.dataset.turn, offset: top - box.top } : undefined;
    }
    return undefined;
  };
  /** The place at the top of the view: in the turn drawn there, as it shows; else (a space) as the sizes say. */
  const placeOf = (scroller: HTMLElement, list: HTMLElement): Anchor | undefined => {
    const top = scroller.getBoundingClientRect().top;
    const listTop = list.getBoundingClientRect().top;
    const drawn = placeAt(list, top);
    if (drawn !== undefined) return drawn;
    const { turns, offsets } = untrack(layout);
    return anchorAt(
      offsets,
      turns.map((turn) => turn.key),
      top - listTop,
    );
  };

  /** Reads where the view is, now. */
  const track = () => {
    const scroller = deps.scroller();
    const list = transcript();
    if (scroller === undefined || list === undefined) return;
    transcriptTop = scroller.scrollTop - (scroller.getBoundingClientRect().top - list.getBoundingClientRect().top);
    set(view, { place: placeOf(scroller, list), height: scroller.clientHeight });
  };
  let tracking = 0;
  /** Reads where the view is in the next frame: from a resize heard, whose redraw would resize again within it. */
  const trackSoon = () => {
    if (tracking !== 0) return;
    tracking = requestAnimationFrame(() => {
      tracking = 0;
      track();
    });
  };

  let bumping = 0;
  /** What the sizes heard since the last frame change: the whole layout, or only where it ends (the running last turn). */
  let relayout = false;
  let grown = false;
  /** What was measured is drawn from the next frame: changing the layout while sizes are heard would loop. */
  const applySoon = () => {
    if (bumping !== 0) return;
    bumping = requestAnimationFrame(() => {
      bumping = 0;
      const whole = relayout || !extend();
      relayout = grown = false;
      // The end moved in place, the frame is worked out again: the same unless the turn grew past the view's reach.
      set(whole ? version : grew, (at) => at + 1);
    });
  };
  let observer: ResizeObserver | undefined;
  const sizesHeard = (entries: readonly ResizeObserverEntry[]) => {
    // The thread whose turns are drawn now: a turn's element may stay as another thread's turn of the same key.
    const thread = transcript()?.dataset.thread;
    if (thread === undefined) return;
    const turns = untrack(deps.turns);
    // Its turns, if they are the thread's whose turns are drawn: a running turn is told by its view.
    const index = thread === untrack(deps.thread) ? indicesOf(turns) : undefined;
    for (const entry of entries) {
      const element = entry.target as HTMLElement;
      const key = element.dataset.turn;
      const size = entry.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight;
      // A turn not shown (the view hidden) measures nothing.
      if (key === undefined || !element.isConnected || size <= 0) continue;
      const at = index?.get(key);
      const running = at !== undefined && turns[at]!.end === undefined;
      if (!sizes.set(thread, key, size, !running)) continue;
      if (running && at === turns.length - 1) grown = true;
      else relayout = true;
    }
    if (relayout || grown) applySoon();
  };

  /**
   * Waits, a frame at a time, for turn `key` to be drawn, then hands over its element. Given up on, it stops aiming at
   * the place it waited for (`aimed`, the goal when it was called), not at one aimed at since.
   */
  const whenDrawn = (key: string, then: (element: HTMLElement) => void, frames = DRAW_FRAMES, aimed = peek(goal)) =>
    afterDraw(() => {
      const element = turnElement(key);
      if (element !== undefined) then(element);
      else if (frames > 1) whenDrawn(key, then, frames - 1, aimed);
      else if (peek(goal) === aimed) set(goal, undefined);
    });

  const turnWindow = {
    frame: (): TurnFrame => get(frame),
    /** A turn's element as it is placed (a `ref`): measured while it is drawn. */
    measure: (element: HTMLElement) => {
      observer ??= new ResizeObserver(sizesHeard);
      observer.observe(element);
      return () => observer?.unobserve(element);
    },
    turnElement,
    track,
    trackSoon,
    /** Draws the turns at `to` (none: where the view is), as the view goes there. */
    aim: (to: Goal | undefined) => set(goal, to),
    /** Whether the view is headed somewhere it has not been placed yet. */
    aiming: () => peek(goal) !== undefined,
    /** The view was placed where it was headed: from now on what is drawn follows where it is. */
    release: () =>
      batch(() => {
        track();
        set(goal, undefined);
      }),
    whenDrawn,
    /** Where turn `key` starts in what the scroller scrolls: as it is drawn, else as the sizes say. */
    topOf: (key: string): number | undefined => {
      const element = turnElement(key);
      const scroller = deps.scroller();
      if (element !== undefined && scroller !== undefined)
        return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const { turns, offsets } = untrack(layout);
      const index = indicesOf(turns).get(key);
      return index === undefined ? undefined : transcriptTop + offsets[index]!;
    },
    /** Where the view's top is, as a place in the turn there: drawn, as it shows; else as the sizes say. */
    anchorAtTop: (): Anchor | undefined => {
      const scroller = deps.scroller();
      const list = transcript();
      return scroller === undefined || list === undefined ? undefined : placeOf(scroller, list);
    },
    /** The turn at the transcript's place `y` (px from its top), as the sizes say. */
    turnAt: (y: number) => {
      const { turns, offsets } = untrack(layout);
      return turns[turnAt(offsets, y)];
    },
    /** Follows the focus in `content` while it is in the page; returns the end. */
    start: (content: HTMLElement) => {
      const focusIn = (event: FocusEvent) => {
        const turn = (event.target as Element | null)?.closest?.<HTMLElement>(".transcript > .turn");
        set(focused, turn?.dataset.turn);
      };
      const focusOut = (event: FocusEvent) => {
        if (!(event.relatedTarget instanceof Node) || !content.contains(event.relatedTarget)) set(focused, undefined);
      };
      content.addEventListener("focusin", focusIn);
      content.addEventListener("focusout", focusOut);
      return () => {
        content.removeEventListener("focusin", focusIn);
        content.removeEventListener("focusout", focusOut);
        cancelAnimationFrame(tracking);
        tracking = 0;
      };
    },
  };
  // Made in the chat view's instance: it ends with it.
  onCleanup(() => {
    cancelAnimationFrame(tracking);
    cancelAnimationFrame(bumping);
    observer?.disconnect();
  });
  return turnWindow;
}

export type TurnWindow = ReturnType<typeof createTurnWindow>;
