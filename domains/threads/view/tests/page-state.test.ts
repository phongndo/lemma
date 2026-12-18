import { describe, expect, test } from "vitest";
import { CLOSED, IDLE, SHOWING, cardAfter, cardOpenOn, edgeAfter, titleAfter } from "../src/page.ts";
import type { Title } from "../src/page.ts";

describe("the pane's edge", () => {
  test("drags from a press until its own pointer lets go, or the edge goes", () => {
    const dragging = edgeAfter(IDLE, { _tag: "Pressed", pointerId: 1 });
    expect(dragging).toEqual({ _tag: "Dragging", pointerId: 1 });
    // A second pointer pressed mid-drag, and its release, leave the first drag alone.
    expect(edgeAfter(dragging, { _tag: "Pressed", pointerId: 2 })).toBe(dragging);
    expect(edgeAfter(dragging, { _tag: "Released", pointerId: 2 })).toBe(dragging);
    expect(edgeAfter(dragging, { _tag: "Released", pointerId: 1 })).toBe(IDLE);
    expect(edgeAfter(dragging, { _tag: "Gone" })).toBe(IDLE);
    // Still, a release or the edge going changes nothing.
    expect(edgeAfter(IDLE, { _tag: "Released", pointerId: 1 })).toBe(IDLE);
    expect(edgeAfter(IDLE, { _tag: "Gone" })).toBe(IDLE);
  });
});

describe("the thread card", () => {
  test("opens over the thread it was asked on, and closes when another shows, a menu opens, or it is asked again", () => {
    const open = cardAfter(CLOSED, { _tag: "Toggled", sessionId: "a" });
    expect(cardOpenOn(open, "a")).toBe(true);
    expect(cardOpenOn(open, "b")).toBe(false);
    expect(cardAfter(open, { _tag: "ThreadShown", sessionId: "a" })).toBe(open);
    expect(cardAfter(open, { _tag: "ThreadShown", sessionId: "b" })).toBe(CLOSED);
    expect(cardAfter(open, { _tag: "ThreadShown", sessionId: undefined })).toBe(CLOSED);
    expect(cardAfter(open, { _tag: "MenuOpened" })).toBe(CLOSED);
    expect(cardAfter(open, { _tag: "Toggled", sessionId: "a" })).toBe(CLOSED);
    // Asked on another thread than the one it is open for, it opens there.
    expect(cardAfter(open, { _tag: "Toggled", sessionId: "b" })).toEqual({ _tag: "Open", sessionId: "b" });
    // With no thread shown, there is nothing to open it over.
    expect(cardAfter(CLOSED, { _tag: "Toggled", sessionId: undefined })).toBe(CLOSED);
  });
});

describe("the title's rename", () => {
  const editing = (draft: string): Title => {
    const asked = titleAfter(SHOWING, { _tag: "Asked", sessionId: "a", title: "First" }).title;
    return titleAfter(asked, { _tag: "Typed", draft }).title;
  };

  test("starts at the thread's title, and takes what is typed", () => {
    expect(titleAfter(SHOWING, { _tag: "Asked", sessionId: "a", title: "First" })).toEqual({
      title: { _tag: "Renaming", sessionId: "a", from: "First", draft: "First" },
    });
    expect(editing("Second")).toEqual({ _tag: "Renaming", sessionId: "a", from: "First", draft: "Second" });
    // Typed with nothing being edited (a late input event): nothing.
    expect(titleAfter(SHOWING, { _tag: "Typed", draft: "x" })).toEqual({ title: SHOWING });
  });

  test("renames the thread it was for once committed, unless what was typed is blank or the title it had", () => {
    expect(titleAfter(editing("Renamed"), { _tag: "Committed" })).toEqual({ title: SHOWING, rename: { sessionId: "a", title: "Renamed" } });
    expect(titleAfter(editing("  "), { _tag: "Committed" })).toEqual({ title: SHOWING });
    expect(titleAfter(editing("First "), { _tag: "Committed" })).toEqual({ title: SHOWING });
    expect(titleAfter(editing("Renamed"), { _tag: "Cancelled" })).toEqual({ title: SHOWING });
    // Committed twice (Enter, then the field's blur as it goes): renamed once.
    expect(titleAfter(SHOWING, { _tag: "Committed" })).toEqual({ title: SHOWING });
  });

  test("commits an edit for the thread it was for when another thread shows", () => {
    const renaming = editing("Renamed");
    expect(titleAfter(renaming, { _tag: "ThreadShown", sessionId: "a" })).toEqual({ title: renaming });
    expect(titleAfter(renaming, { _tag: "ThreadShown", sessionId: "b" })).toEqual({ title: SHOWING, rename: { sessionId: "a", title: "Renamed" } });
    expect(titleAfter(renaming, { _tag: "ThreadShown", sessionId: undefined })).toEqual({ title: SHOWING, rename: { sessionId: "a", title: "Renamed" } });
  });
});
