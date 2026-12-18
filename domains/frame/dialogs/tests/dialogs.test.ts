import { describe, expect, test } from "vitest";
import { createDialogs, DialogClosed, dialogMoved, dialogOpen } from "@lemma/frame";
import type { DialogState } from "@lemma/frame";
import { root, set, state, get } from "@lemma/web";

describe("a dialog's state", () => {
  const open = (id: string, seq: number, subject?: unknown): DialogState => ({ _tag: "Open", id, subject, seq });

  test("opens in place of whatever shows, and closes only the opening it names", () => {
    const first = dialogMoved(DialogClosed, { _tag: "Opened", id: "delete", subject: "t1", seq: 1 });
    expect(first).toEqual(open("delete", 1, "t1"));
    const second = dialogMoved(first, { _tag: "Opened", id: "palette", subject: undefined, seq: 2 });
    expect(second).toEqual(open("palette", 2));
    // The first opening's Cancel, or its subject going, leaves the one opened since.
    expect(dialogMoved(second, { _tag: "Dismissed", seq: 1 })).toBe(second);
    expect(dialogMoved(second, { _tag: "SubjectGone", seq: 1 })).toBe(second);
    expect(dialogMoved(second, { _tag: "SubjectGone", seq: 2 })).toEqual(DialogClosed);
    expect(dialogMoved(second, { _tag: "Dismissed" })).toEqual(DialogClosed);
    expect(dialogMoved(DialogClosed, { _tag: "Dismissed" })).toEqual(DialogClosed);
  });

  test("names the opening of one dialog while it shows", () => {
    expect(dialogOpen(open("delete", 3, ["a"]), "delete")?.subject).toEqual(["a"]);
    expect(dialogOpen(open("delete", 3), "palette")).toBeUndefined();
    expect(dialogOpen(DialogClosed, "delete")).toBeUndefined();
  });
});

describe("createDialogs", () => {
  test("closes a dialog whose subject goes, so nothing is left open with nothing shown", () => {
    root((dispose) => {
      const dialogs = createDialogs();
      const threads = state<readonly string[]>(["t1", "t2"]);
      dialogs.open("thread.delete", { subject: "t1", holds: () => get(threads).includes("t1") });
      expect(dialogs.current()).toBe("thread.delete");
      expect(dialogOpen(dialogs.state(), "thread.delete")?.subject).toBe("t1");
      set(threads, ["t2"]);
      expect(dialogs.current()).toBeUndefined();
      // A subject gone already closes it as it opens.
      dialogs.open("thread.delete", { subject: "t1", holds: () => get(threads).includes("t1") });
      expect(dialogs.state()).toEqual(DialogClosed);
      dispose();
    });
  });

  test("gives each opening a seq of its own, and closes only the opening a dialog names", () => {
    root((dispose) => {
      const dialogs = createDialogs();
      dialogs.open("palette");
      const first = dialogOpen(dialogs.state(), "palette")!;
      dialogs.open("palette", { subject: "threads" });
      const again = dialogOpen(dialogs.state(), "palette")!;
      expect(again.seq).not.toBe(first.seq);
      expect(again.subject).toBe("threads");
      dialogs.close(first.seq);
      expect(dialogs.current()).toBe("palette");
      // A subject that went from an opening no longer showing closes nothing.
      const threads = state<readonly string[]>(["t1"]);
      dialogs.open("thread.delete", { subject: "t1", holds: () => get(threads).includes("t1") });
      dialogs.open("palette");
      set(threads, []);
      expect(dialogs.current()).toBe("palette");
      dialogs.open(undefined);
      expect(dialogs.current()).toBeUndefined();
      dispose();
    });
  });
});
