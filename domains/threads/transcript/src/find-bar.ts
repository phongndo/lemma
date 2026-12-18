import type { TurnView } from "@lemma/threads";
import { currentOwner, effect, latest, on, onCleanup, owned, ref, root, signalOf, untrack, view } from "@lemma/web";
import { ChevronDownIcon, SearchIcon, XIcon, markdownText } from "@lemma/look";
import { MAX_MATCHES, finderOf, indexOf, matchAt, pieceAt, step, totalOf, turnText } from "./find.ts";
import type { Finder, Piece } from "./find.ts";

/** The highlights' names: every match, and the one gone to (`::highlight(chat-find)` in chat.css). */
const ALL = "chat-find";
const CURRENT = "chat-find-current";

/** A drawn turn of the transcript: `.transcript > .turn`, by its key (`data-turn`). */
const isTurn = (element: Element) => element.matches(".transcript > .turn");

/** The shown text under `root`, joined, with where each text node starts in it; `skip` leaves out an element and what it holds. */
function readText(root: HTMLElement, skip?: (element: Element) => boolean) {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = "";
  const shown = new Map<Element, boolean>();
  const walker = document.createTreeWalker(
    root,
    skip === undefined ? NodeFilter.SHOW_TEXT : NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    skip === undefined
      ? null
      : { acceptNode: (node) => (node instanceof Element ? (skip(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT) },
  );
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
    const parent = node.parentElement;
    if (node.data === "" || parent === null) continue;
    let visible = shown.get(parent);
    if (visible === undefined) shown.set(parent, (visible = parent.checkVisibility()));
    if (!visible) continue;
    nodes.push(node);
    starts.push(text.length);
    text += node.data;
  }
  return { nodes, starts, text };
}

/** What a turn not drawn shows, read once per turn and fold setting: a turn's view is replaced, not changed, as its log grows. */
const texts = new WeakMap<TurnView, { readonly fold: boolean; readonly text: string }>();
const textOf = (turn: TurnView, fold: boolean) => {
  const found = texts.get(turn);
  if (found !== undefined && found.fold === fold) return found.text;
  const text = turnText(turn, { fold, markdown: markdownText });
  texts.set(turn, { fold, text });
  return text;
};

export interface FindBarProps {
  /** The transcript's content, searched. */
  readonly content: HTMLElement;
  readonly scroller: HTMLElement;
  /** The thread's turns: a turn not drawn is searched in what it shows of itself (`turnText`). */
  readonly turns: () => readonly TurnView[];
  /** Whether a finished turn's work is folded, which leaves it out of what the turn shows. */
  readonly fold: boolean;
  /** Draws turn `key` near the top of the view, and runs `then` once it is on the page. */
  readonly show: (key: string, then: () => void) => void;
  /** The open bar's input, once placed, for the action that opens it to focus. */
  readonly input: (element: HTMLInputElement) => void;
  readonly onClose: () => void;
}

/** The matches found, by piece, and the drawn ones' places as ranges. */
interface Found {
  readonly pieces: readonly Piece[];
  readonly ranges: readonly Range[];
}

/** Whether two searches found the same: the same counts in the same pieces, at the same ranges. */
const sameFound = (a: Found, b: Found): boolean =>
  a.ranges.length === b.ranges.length &&
  a.pieces.length === b.pieces.length &&
  a.ranges.every((range, index) => range === b.ranges[index]) &&
  a.pieces.every((piece, index) => {
    const other = b.pieces[index]!;
    return piece.key === other.key && piece.count === other.count && piece.drawn === other.drawn;
  });

/** What one open bar keeps: its query, the matches, and the one gone to. Made in its instance: its state ends with it. */
function createFind(props: () => FindBarProps) {
  const owner = currentOwner()!;
  const [query, setQuery] = signalOf(owner, "");
  /** Every match in order: how many each turn holds, then the rest; and the drawn ones' places, as ranges. */
  const [found, setFound] = signalOf<Found>(owner, { pieces: [], ranges: [] }, { equals: sameFound });
  const [current, setCurrent] = signalOf(owner, 0);
  /** The match gone to, by its piece and its place there: kept as the matches are counted again. */
  let at: { readonly key: string | undefined; readonly nth: number } | undefined;
  const highlights = typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights : undefined;

  /** What finds the query, made once for it. */
  let finder: { readonly query: string; readonly find: Finder } = { query: "", find: finderOf("") };
  /**
   * Each piece's matches as last searched for a query, to search again only what changed: a drawn turn's ranges, by its
   * element, until its DOM changes (`changed`); the rest of the content's, until it does; a turn not drawn's count, by
   * its view, which is replaced as it changes, and the fold setting.
   */
  let drawnRead = new WeakMap<Element, { readonly query: string; readonly ranges: readonly Range[] }>();
  let restRead: { readonly query: string; readonly ranges: readonly Range[] } | undefined;
  const counted = new WeakMap<TurnView, { readonly query: string; readonly fold: boolean; readonly count: number }>();
  /** What changed in the transcript since it was read: the drawn turns, by element, and whether anything else did. */
  const changed = (records: readonly MutationRecord[]) => {
    for (const record of records) {
      const node = record.target;
      const turn = (node instanceof Element ? node : node.parentElement)?.closest(".transcript > .turn");
      if (turn === null || turn === undefined) restRead = undefined;
      else drawnRead.delete(turn);
    }
  };

  const search = () => {
    const { content, turns, fold } = props();
    const asked = untrack(query);
    if (finder.query !== asked) finder = { query: asked, find: finderOf(asked) };
    const { find } = finder;
    const pieces: Piece[] = [];
    const ranges: Range[] = [];
    let left = MAX_MATCHES;
    /** The ranges of the matches under `root`: every one up to `MAX_MATCHES`, as `left` is applied once read. */
    const rangesIn = (root: HTMLElement, skip?: (element: Element) => boolean): Range[] => {
      const { nodes, starts, text } = readText(root, skip);
      return (nodes.length === 0 ? [] : find(text)).map((match) => {
        const start = pieceAt(starts, match.start);
        const end = pieceAt(starts, match.end, true);
        const range = document.createRange();
        range.setStart(nodes[start.piece]!, start.offset);
        range.setEnd(nodes[end.piece]!, end.offset);
        return range;
      });
    };
    const add = (key: string | undefined, found: readonly Range[]) => {
      const taken = found.length > left ? found.slice(0, Math.max(0, left)) : found;
      left -= taken.length;
      pieces.push({ key, count: taken.length, drawn: ranges.length });
      ranges.push(...taken);
    };
    if (asked.trim() !== "") {
      const drawn = new Map<string, HTMLElement>();
      for (const turn of content.querySelectorAll<HTMLElement>(":scope > .transcript > .turn"))
        if (turn.dataset.turn !== undefined) drawn.set(turn.dataset.turn, turn);
      for (const turn of untrack(turns)) {
        const element = drawn.get(turn.key);
        if (element !== undefined) {
          let read = drawnRead.get(element);
          if (read?.query !== asked) drawnRead.set(element, (read = { query: asked, ranges: rangesIn(element) }));
          add(turn.key, read.ranges);
          continue;
        }
        let known = counted.get(turn);
        if (known?.query !== asked || known.fold !== fold) counted.set(turn, (known = { query: asked, fold, count: find(textOf(turn, fold)).length }));
        const count = Math.min(known.count, Math.max(0, left));
        left -= count;
        pieces.push({ key: turn.key, count });
      }
      // What shows after the turns (a step streaming, a steer waiting, the session's error): the rest of the content.
      if (restRead?.query !== asked) restRead = { query: asked, ranges: rangesIn(content, isTurn) };
      add(undefined, restRead.ranges);
    }
    const total = totalOf(pieces);
    const kept = at === undefined ? undefined : indexOf(pieces, at.key, at.nth);
    const next = Math.min(kept ?? untrack(current), Math.max(0, total - 1));
    setFound({ pieces, ranges });
    setCurrent(next);
    const place = matchAt(pieces, next);
    at = place === undefined ? undefined : { key: pieces[place.piece]!.key, nth: place.nth };
  };

  /** The range of the match gone to, while it is drawn. */
  const currentRange = (): Range | undefined => {
    const { pieces, ranges } = untrack(found);
    const place = matchAt(pieces, untrack(current));
    const piece = place === undefined ? undefined : pieces[place.piece];
    return piece?.drawn === undefined ? undefined : ranges[piece.drawn + place!.nth];
  };

  /**
   * Brings the current match into view, centred in what the composer leaves visible, unless it is already there; in a
   * turn not drawn, once its turn is drawn and the matches counted again in what it shows.
   */
  const reveal = (draw = true) => {
    const { pieces } = untrack(found);
    const place = matchAt(pieces, untrack(current));
    if (place === undefined) return;
    const piece = pieces[place.piece]!;
    if (piece.drawn === undefined) {
      // Counted again once drawn, in what the turn shows: the match goes to its place there, if it is there.
      if (draw && piece.key !== undefined)
        props().show(piece.key, () => {
          search();
          reveal(false);
        });
      return;
    }
    const range = currentRange();
    if (range === undefined) return;
    const scroller = props().scroller;
    const box = range.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    const covered = parseFloat(getComputedStyle(scroller).getPropertyValue("--composer-height")) || 0;
    const visible = view.height - covered;
    const top = box.top - view.top;
    if (top >= 0 && top + box.height <= visible) return;
    scroller.scrollTop += top - (visible - box.height) / 2;
  };

  const goTo = (index: number) => {
    setCurrent(index);
    const place = matchAt(untrack(found).pieces, index);
    at = place === undefined ? undefined : { key: untrack(found).pieces[place.piece]!.key, nth: place.nth };
    reveal();
  };

  /** A new query starts at the first match and goes there. */
  const ask = (next: string) => {
    setQuery(next);
    at = undefined;
    setCurrent(0);
    search();
    goTo(0);
  };

  const go = (by: 1 | -1) => goTo(step(untrack(current), totalOf(untrack(found).pieces), by));

  /** Follows the transcript and paints the matches while the bar is in the page; returns the end. */
  const start = (bar: HTMLElement) =>
    root((dispose) => {
      search();
      // As the transcript changes (it streams, a disclosure opens, another thread opens, the view draws other turns), the
      // matches follow, once a frame: what changed is searched again, the rest counted as it was.
      let pending = 0;
      const searchSoon = () => {
        if (pending !== 0) return;
        pending = requestAnimationFrame(() => {
          pending = 0;
          search();
        });
      };
      const observer = new MutationObserver((records) => {
        changed(records);
        searchSoon();
      });
      // A class or `hidden` can show or hide text (`checkVisibility`) with nothing else changed.
      observer.observe(props().content, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "hidden"] });
      // A turn not drawn changes with nothing drawn changing (the last, streaming, while the reader is up the thread).
      effect(on(props().turns, searchSoon, { defer: true }));
      effect(() => {
        if (highlights === undefined) return;
        const all = found().ranges;
        current();
        const gone = untrack(currentRange);
        highlights.set(ALL, new Highlight(...all.filter((range) => range !== gone)));
        const marked = new Highlight(...(gone === undefined ? [] : [gone]));
        marked.priority = 1;
        highlights.set(CURRENT, marked);
      });
      onCleanup(() => {
        highlights?.delete(ALL);
        highlights?.delete(CURRENT);
      });
      // Its own: the keymap leaves a handled key alone (Escape also stops a running turn).
      const keydown = (event: KeyboardEvent) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          go(event.shiftKey ? -1 : 1);
        } else if (event.key === "Escape") {
          event.preventDefault();
          props().onClose();
        }
      };
      bar.addEventListener("keydown", keydown);
      return () => {
        bar.removeEventListener("keydown", keydown);
        observer.disconnect();
        cancelAnimationFrame(pending);
        // What it found holds the transcript's nodes: let them go with the bar.
        setFound({ pieces: [], ranges: [] });
        drawnRead = new WeakMap();
        restRead = undefined;
        dispose();
      };
    });

  /** The bar's input, once placed. */
  let input: HTMLInputElement | undefined;
  const placeInput = (element: HTMLInputElement) => {
    input = element;
    props().input(element);
    return () => {
      input = undefined;
    };
  };
  const close = () => {
    input?.blur();
    props().onClose();
  };

  return { query, found, current, ask, go, start, placeInput, close };
}

/**
 * Find in the chat, over what it shows: a bar over its top that highlights
 * every place the query occurs and goes from one to the next, keeping up as
 * the transcript changes. What a closed disclosure holds is not shown, so
 * not found. A turn of a long thread that is not drawn is searched in what it
 * shows of itself (its prompts and answers), and drawn when a match in it is
 * gone to.
 */
export const FindBar = view<FindBarProps>("ChatFindBar", (h, props, model) => {
  const now = latest(model, "props", props);
  const find = owned(model, "find", () => createFind(now));
  const count = totalOf(find.found().pieces);
  return h.div
    .class("chat-find")
    .attr("role", "search")
    .onMount(ref<HTMLElement>(find.start))
    .children(
      SearchIcon(h),
      h.input
        .class("chat-find-input")
        .attrs({ type: "text", placeholder: "Find in thread", "aria-label": "Find in thread", spellcheck: "false", autocomplete: "off" })
        .prop("value", find.query())
        .on("input", ({ value }) => (find.ask(value), undefined))
        .onMount(ref<HTMLInputElement>(find.placeInput)),
      find.query().trim() !== ""
        ? h.span
            .class("chat-find-count")
            .attr("aria-live", "polite")
            .children(count === 0 ? "No results" : `${find.current() + 1}/${count}`)
        : null,
      h.button
        .class("icon-button chat-find-previous")
        .attrs({ "aria-label": "Previous match", "data-tip": "Previous (⇧↵)" })
        .prop("disabled", count === 0)
        .on("click", () => (find.go(-1), undefined))
        .children(ChevronDownIcon(h)),
      h.button
        .class("icon-button")
        .attrs({ "aria-label": "Next match", "data-tip": "Next (↵)" })
        .prop("disabled", count === 0)
        .on("click", () => (find.go(1), undefined))
        .children(ChevronDownIcon(h)),
      h.button
        .class("icon-button")
        .attrs({ "aria-label": "Close find", "data-tip": "Close (Esc)" })
        .on("click", () => (find.close(), undefined))
        .children(XIcon(h)),
    );
});
