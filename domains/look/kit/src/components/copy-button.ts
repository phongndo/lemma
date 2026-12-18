import { get, local, onUnmount, peek, set, view } from "@lemma/web";
import { copyText } from "@lemma/web/clipboard";
import type { CopyButtonProps } from "@lemma/look";
import { CheckIcon, Icon, XIcon } from "@lemma/look";

/**
 * What a copy button shows: its icon, or for a moment whether copying took (`Shown`). Each click is a copy of its own
 * (`seq`): only the latest one's answer shows, and only its moment ends.
 */
export type Copy =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Copying"; readonly seq: number }
  | { readonly _tag: "Shown"; readonly seq: number; readonly ok: boolean };

/** What moves a copy button's state. */
export type CopyMove =
  /** Clicked: copy `seq` starts, in place of any before it. */
  | { readonly _tag: "Clicked"; readonly seq: number }
  /** The clipboard answered copy `seq`. */
  | { readonly _tag: "Answered"; readonly seq: number; readonly ok: boolean }
  /** Copy `seq`'s moment is over. */
  | { readonly _tag: "Faded"; readonly seq: number };

export const CopyIdle: Copy = { _tag: "Idle" };

/** The state after `move`. */
export const copyMoved = (copy: Copy, move: CopyMove): Copy => {
  switch (move._tag) {
    case "Clicked":
      return { _tag: "Copying", seq: move.seq };
    case "Answered":
      return copy._tag === "Copying" && copy.seq === move.seq ? { _tag: "Shown", seq: move.seq, ok: move.ok } : copy;
    case "Faded":
      return copy._tag === "Shown" && copy.seq === move.seq ? CopyIdle : copy;
  }
};

/** An icon button that copies its text, then shows for a moment whether that worked. */
export const CopyButton = view<CopyButtonProps>("CopyButton", (h, props, model) => {
  const copy = local<Copy>(model, "copy", CopyIdle);
  /** The latest copy's `seq`, its moment's timer, and whether the button is gone, when no answer may show. */
  const kept = peek(local<{ seq: number; timer?: ReturnType<typeof setTimeout>; ended?: boolean }>(model, "kept", () => ({ seq: 0 })));
  const move = (next: CopyMove) => set(copy, (now) => copyMoved(now, next));
  // The timer ends with the button, and an answer that comes after arms none.
  onUnmount(model, "timer", () => {
    kept.ended = true;
    clearTimeout(kept.timer);
  });
  const start = () => {
    const seq = ++kept.seq;
    move({ _tag: "Clicked", seq });
    void copyText(props.text).then((ok) => {
      if (kept.ended === true || seq !== kept.seq) return;
      move({ _tag: "Answered", seq, ok });
      clearTimeout(kept.timer);
      kept.timer = setTimeout(() => move({ _tag: "Faded", seq }), 1500);
    });
  };
  const now = get(copy);
  const shown = now._tag === "Shown" ? now.ok : undefined;
  return h.button
    .class(`icon-button ${props.class ?? ""}`)
    .attrs({
      type: "button",
      "aria-label": props.label,
      "data-tip": shown === undefined ? props.label : shown ? "Copied" : "Copy failed",
    })
    .on("click", () => (start(), undefined))
    .children(shown === undefined ? Icon(h, { name: props.icon ?? "copy" }) : shown ? CheckIcon(h) : XIcon(h));
});
