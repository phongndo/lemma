/*
 * Find in the chat: where a query occurs in the transcript's text, and which
 * text node each place falls in; and, for a long thread whose turns are not
 * all drawn, what a turn not drawn holds of it, from its data. Pure, so the
 * find bar only reads the DOM and highlights.
 */
import type { TextContent } from "@lemma/llm";
import { foldTurn } from "@lemma/threads";
import type { Item, TurnView } from "@lemma/threads";

/** More than this many matches are not counted or highlighted: the first ones are. */
export const MAX_MATCHES = 2000;

export interface Match {
  readonly start: number;
  readonly end: number;
}

/** Where a query occurs in `text`, the first `limit` places: what `finderOf` makes. */
export type Finder = (text: string, limit?: number) => Match[];

/**
 * What finds `query` in a text, ignoring case, without overlaps; nothing for a blank query. Make one per query and
 * use it for every text searched: it builds its pattern once.
 */
export function finderOf(query: string): Finder {
  if (query.trim() === "") return () => [];
  // The `i` flag folds case char by char, so offsets stay the text's own (lowercasing can change a string's length).
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  return (text, limit = MAX_MATCHES) => {
    const found: Match[] = [];
    if (limit <= 0) return found;
    // A query that is not blank matches one char or more, so each match moves on.
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
      found.push({ start: match.index, end: match.index + match[0].length });
      if (found.length >= limit) break;
    }
    return found;
  };
}

/** Where `query` occurs in `text`, ignoring case, without overlaps, the first `limit`; nothing for a blank query. */
export const findMatches = (text: string, query: string, limit = MAX_MATCHES): Match[] => finderOf(query)(text, limit);

/** How many times `query` occurs in `text`, as `findMatches` finds them, up to `limit`. */
export const countMatches = (text: string, query: string, limit = MAX_MATCHES): number => findMatches(text, query, limit).length;

/**
 * Which piece an offset into the pieces' joined text falls in, and where in
 * it: `starts` are the pieces' offsets, ascending. `end` reads an offset at a
 * boundary as the end of the piece before it, as a match's end is.
 */
export function pieceAt(starts: readonly number[], offset: number, end = false): { readonly piece: number; readonly offset: number } {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (end ? starts[middle]! < offset : starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return { piece: low, offset: offset - (starts[low] ?? 0) };
}

/** The match after (or before) `current` among `count`, round. */
export function step(current: number, count: number, by: 1 | -1): number {
  return count === 0 ? 0 : (current + by + count) % count;
}

const promptOf = (item: Extract<Item, { kind: "user" }>) =>
  item.content
    .filter((part): part is TextContent => part.type === "text")
    .map((part) => part.text)
    .join("\n\n");

/**
 * What a turn not drawn shows of itself, for find: its prompts, and the answers it shows (`markdown` reads one as the
 * text a reader sees). Folded (`fold`), only the answers outside its folds: a closed fold, thought, or call is not
 * searched, drawn or not.
 */
export function turnText(turn: TurnView, options: { readonly fold: boolean; readonly markdown: (source: string) => string }): string {
  const folded = options.fold ? foldTurn(turn) : undefined;
  const items = folded === undefined ? turn.items : folded.flatMap((entry) => (entry.kind === "work" ? [] : [entry.item]));
  const parts: string[] = [];
  for (const item of items) {
    if (item.kind === "user") parts.push(promptOf(item));
    else if (item.kind === "assistant")
      for (const block of item.blocks) if (block.kind === "text" && block.text.trim() !== "") parts.push(options.markdown(block.text));
  }
  return parts.join("\n");
}

/**
 * What a piece of the transcript holds of a query, in order: a turn's matches (`key`), counted in what it shows when
 * drawn (`drawn`: where its matches start among the drawn ones) and in its data when not, then those after the turns
 * (no key).
 */
export interface Piece {
  readonly key: string | undefined;
  readonly count: number;
  readonly drawn?: number | undefined;
}

/** Every match the pieces hold, counted. */
export const totalOf = (pieces: readonly Piece[]): number => pieces.reduce((sum, piece) => sum + piece.count, 0);

/** Which piece match `index` (of all of them) is in, and which of its own it is; undefined past the last. */
export function matchAt(pieces: readonly Piece[], index: number): { readonly piece: number; readonly nth: number } | undefined {
  let before = 0;
  for (let piece = 0; piece < pieces.length; piece++) {
    const count = pieces[piece]!.count;
    if (index < before + count) return { piece, nth: index - before };
    before += count;
  }
  return undefined;
}

/**
 * The index (of all) of the `nth` match of the piece `key`, after the pieces were counted again (a turn drawn or left
 * out since, the transcript grown): its last one, if it has fewer now, or the next piece's first if it has none.
 * Undefined when no piece has that key.
 */
export function indexOf(pieces: readonly Piece[], key: string | undefined, nth: number): number | undefined {
  let before = 0;
  for (const piece of pieces) {
    if (piece.key === key) {
      if (piece.count > 0) return before + Math.min(nth, piece.count - 1);
      return before < totalOf(pieces) ? before : undefined;
    }
    before += piece.count;
  }
  return undefined;
}
