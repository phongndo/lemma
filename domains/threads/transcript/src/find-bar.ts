import { effect, fieldText, latest, onCleanup, owned, ref, root, signal, textValue, untrack, view } from "@lemma/web";
import { ChevronDownIcon, SearchIcon, XIcon } from "@lemma/look";
import { findMatches, pieceAt, step } from "./find.ts";

/** The highlights' names: every match, and the one gone to (`::highlight(chat-find)` in chat.css). */
const ALL = "chat-find";
const CURRENT = "chat-find-current";

/** The transcript's shown text, joined, with where each text node starts in it. */
function readText(root: HTMLElement) {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = "";
  const shown = new Map<Element, boolean>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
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

export interface FindBarProps {
  /** The transcript's content, searched. */
  readonly content: HTMLElement;
  readonly scroller: HTMLElement;
  /** The open bar's input, once placed, for the action that opens it to focus. */
  readonly input: (element: HTMLInputElement) => void;
  readonly onClose: () => void;
}

/** What one open bar keeps: its query, the matches, and the one gone to. */
function createFind(props: () => FindBarProps) {
  const [query, setQuery] = signal("");
  const [ranges, setRanges] = signal<readonly Range[]>([]);
  const [current, setCurrent] = signal(0);
  const highlights = typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights : undefined;

  const search = () => {
    const { nodes, starts, text } = readText(props().content);
    const found = nodes.length === 0 ? [] : findMatches(text, untrack(query));
    setRanges(
      found.map((match) => {
        const start = pieceAt(starts, match.start);
        const end = pieceAt(starts, match.end, true);
        const range = document.createRange();
        range.setStart(nodes[start.piece]!, start.offset);
        range.setEnd(nodes[end.piece]!, end.offset);
        return range;
      }),
    );
    setCurrent((at) => Math.min(at, Math.max(0, found.length - 1)));
  };

  /** Brings the current match into view, centred in what the composer leaves visible, unless it is already there. */
  const reveal = () => {
    const range = untrack(ranges)[untrack(current)];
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

  /** A new query starts at the first match and goes there. */
  const ask = (next: string) => {
    setQuery(next);
    setCurrent(0);
    search();
    reveal();
  };

  const go = (by: 1 | -1) => {
    setCurrent((at) => step(at, untrack(ranges).length, by));
    reveal();
  };

  /** Follows the transcript and paints the matches while the bar is in the page; returns the end. */
  const start = (bar: HTMLElement) =>
    root((dispose) => {
      search();
      // As the transcript changes (it streams, a disclosure opens, another thread opens), the matches follow, once a frame.
      let pending = 0;
      const observer = new MutationObserver(() => {
        if (pending !== 0) return;
        pending = requestAnimationFrame(() => {
          pending = 0;
          search();
        });
      });
      observer.observe(props().content, { childList: true, subtree: true, characterData: true });
      effect(() => {
        if (highlights === undefined) return;
        const all = ranges();
        const at = all[current()];
        highlights.set(ALL, new Highlight(...all.filter((range) => range !== at)));
        const marked = new Highlight(...(at === undefined ? [] : [at]));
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

  return { query, ranges, current, ask, go, start, placeInput, close };
}

/**
 * Find in the chat, over what it shows: a bar over its top that highlights
 * every place the query occurs and goes from one to the next, keeping up as
 * the transcript changes. What a closed disclosure holds is not shown, so
 * not found.
 */
export const FindBar = view<FindBarProps>("ChatFindBar", (h, props, model) => {
  const now = latest(model, "props", props);
  const find = owned(model, "find", () => createFind(now));
  const count = find.ranges().length;
  return h.div
    .class("chat-find")
    .attr("role", "search")
    .onMount(ref<HTMLElement>(find.start))
    .children(
      SearchIcon(h),
      h.input
        .class("chat-find-input")
        .attrs({ type: "text", placeholder: "Find in thread", "aria-label": "Find in thread", spellcheck: "false", autocomplete: "off" })
        .prop(textValue, fieldText(find.query()))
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
