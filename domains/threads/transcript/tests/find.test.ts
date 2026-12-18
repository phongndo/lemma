import { describe, expect, it } from "vitest";
import type { EventData } from "@lemma/sessions";
import { assistant, branch, toolResult, transcriptOf, user } from "@lemma/threads/testing";
import { MAX_MATCHES, countMatches, findMatches, indexOf, matchAt, pieceAt, step, totalOf, turnText } from "../src/find.ts";
import type { Piece } from "../src/find.ts";

describe("findMatches", () => {
  it("finds every place, ignoring case, without overlaps", () => {
    expect(findMatches("Tests pass; the test aaa", "test")).toEqual([
      { start: 0, end: 4 },
      { start: 16, end: 20 },
    ]);
    expect(findMatches("aaaa", "aa")).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  it("reads the query as text, not a pattern", () => {
    expect(findMatches("a.b axb (c)", "a.b")).toEqual([{ start: 0, end: 3 }]);
    expect(findMatches("f(x) [1]", "(x) [")).toEqual([{ start: 1, end: 6 }]);
  });

  it("keeps the text's own offsets where lowercasing would change its length", () => {
    // "İ".toLowerCase() is two code units long.
    expect(findMatches("İİ ok", "ok")).toEqual([{ start: 3, end: 5 }]);
  });

  it("finds nothing for a blank query, and stops at the most it counts", () => {
    expect(findMatches("a b", " ")).toEqual([]);
    expect(findMatches("a".repeat(MAX_MATCHES + 5), "a")).toHaveLength(MAX_MATCHES);
  });
});

describe("pieceAt", () => {
  // Pieces "ab", "cde", "f" joined: "abcdef".
  const starts = [0, 2, 5];

  it("finds the piece an offset falls in", () => {
    expect(pieceAt(starts, 0)).toEqual({ piece: 0, offset: 0 });
    expect(pieceAt(starts, 3)).toEqual({ piece: 1, offset: 1 });
    expect(pieceAt(starts, 5)).toEqual({ piece: 2, offset: 0 });
  });

  it("reads a boundary as the end of the piece before it, for a match's end", () => {
    expect(pieceAt(starts, 2, true)).toEqual({ piece: 0, offset: 2 });
    expect(pieceAt(starts, 6, true)).toEqual({ piece: 2, offset: 1 });
    expect(pieceAt(starts, 0, true)).toEqual({ piece: 0, offset: 0 });
  });
});

describe("step", () => {
  it("goes round", () => {
    expect(step(2, 3, 1)).toBe(0);
    expect(step(0, 3, -1)).toBe(2);
    expect(step(0, 0, 1)).toBe(0);
  });
});

describe("countMatches", () => {
  it("counts as findMatches finds, up to the limit", () => {
    expect(countMatches("Apple, apple, APPLE", "apple")).toBe(3);
    expect(countMatches("Apple, apple, APPLE", "apple", 2)).toBe(2);
    expect(countMatches("Apple", " ")).toBe(0);
  });
});

describe("the matches by piece", () => {
  // Turn t1 drawn, with 2; t2 not drawn, with 3; t3 none; then 1 after the turns.
  const pieces: Piece[] = [
    { key: "t1", count: 2, drawn: 0 },
    { key: "t2", count: 3 },
    { key: "t3", count: 0 },
    { key: undefined, count: 1, drawn: 2 },
  ];

  it("counts every piece's", () => {
    expect(totalOf(pieces)).toBe(6);
    expect(totalOf([])).toBe(0);
  });

  it("finds the piece a match is in, and which of its own it is", () => {
    expect(matchAt(pieces, 0)).toEqual({ piece: 0, nth: 0 });
    expect(matchAt(pieces, 2)).toEqual({ piece: 1, nth: 0 });
    expect(matchAt(pieces, 4)).toEqual({ piece: 1, nth: 2 });
    expect(matchAt(pieces, 5)).toEqual({ piece: 3, nth: 0 });
    expect(matchAt(pieces, 6)).toBeUndefined();
  });

  it("finds a match again by its piece once counted again", () => {
    expect(indexOf(pieces, "t2", 1)).toBe(3);
    // Fewer in the piece now: its last.
    expect(indexOf(pieces, "t2", 7)).toBe(4);
    // None in it now: the next piece's first.
    expect(indexOf(pieces, "t3", 0)).toBe(5);
    expect(indexOf(pieces, undefined, 0)).toBe(5);
    expect(indexOf(pieces, "t9", 0)).toBeUndefined();
    expect(indexOf([{ key: "t1", count: 0 }], "t1", 0)).toBeUndefined();
  });
});

describe("turnText", () => {
  const turnOf = (...data: EventData[]) => transcriptOf(branch({ type: "turn-start", turnId: "t1" }, ...data)).turns[0]!;
  const markdown = (source: string) => source.replaceAll("**", "");
  const turn = turnOf(
    user("Find the **apple**", "t1"),
    {
      type: "message",
      turnId: "t1",
      stepId: "s1",
      message: assistant([
        { type: "thinking", thinking: "An apple in a thought" },
        { type: "text", text: "Looking for the apple" },
        { type: "toolCall", id: "c1", name: "bash", arguments: { command: "grep apple" } },
      ]),
    },
    toolResult("c1", "apple.txt", { turnId: "t1", stepId: "s1" }),
    { type: "message", turnId: "t1", stepId: "s2", message: assistant([{ type: "text", text: "The **apple** is in apple.txt" }]) },
    { type: "turn-end", turnId: "t1", reason: "done" },
  );

  it("reads a turn's prompts and answers as shown, leaving out thoughts and calls", () => {
    expect(turnText(turn, { fold: false, markdown })).toBe("Find the **apple**\nLooking for the apple\nThe apple is in apple.txt");
  });

  it("leaves out what a finished turn's fold holds, when work folds", () => {
    expect(turnText(turn, { fold: true, markdown })).toBe("Find the **apple**\nThe apple is in apple.txt");
  });
});
