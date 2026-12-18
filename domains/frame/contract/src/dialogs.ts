import { currentOwner, effect, get, set, state, stateOf, untrack } from "@lemma/web";
import type { Accessor } from "@lemma/web";

/**
 * Which dialog shows: none, or one opening of a dialog by its id, with what it is about (`subject`: a thread's id, the
 * page the palette opens at). Each opening has a `seq` of its own, even of the dialog already open: a dialog keys what
 * it draws by it, so opening it again draws it afresh.
 */
export type DialogState = { readonly _tag: "Closed" } | { readonly _tag: "Open"; readonly id: string; readonly subject: unknown; readonly seq: number };

/** What moves a dialog's state. */
export type DialogMove =
  /** Opened, in place of whatever showed. */
  | { readonly _tag: "Opened"; readonly id: string; readonly subject: unknown; readonly seq: number }
  /** Closed by a person or a plugin: the opening `seq` only, so an opening since stays; without one, whichever shows. */
  | { readonly _tag: "Dismissed"; readonly seq?: number }
  /** What opening `seq` is about went (a thread deleted elsewhere): it closes. */
  | { readonly _tag: "SubjectGone"; readonly seq: number };

export const DialogClosed: DialogState = { _tag: "Closed" };

/** The state after `move`. */
export const dialogMoved = (state: DialogState, move: DialogMove): DialogState => {
  switch (move._tag) {
    case "Opened":
      return { _tag: "Open", id: move.id, subject: move.subject, seq: move.seq };
    case "Dismissed":
    case "SubjectGone":
      return state._tag === "Open" && (move.seq === undefined || move.seq === state.seq) ? DialogClosed : state;
  }
};

/** The opening of dialog `id`, while it shows: what the dialog draws from. */
export const dialogOpen = (state: DialogState, id: string): Extract<DialogState, { readonly _tag: "Open" }> | undefined =>
  state._tag === "Open" && state.id === id ? state : undefined;

/** How a dialog opens: what it is about, and while when that is still there. */
export interface DialogOpening {
  /** What it is about, which it draws from: the state carries it, so nothing keeps it in a signal of its own. */
  readonly subject?: unknown;
  /**
   * Whether the subject is still there, read as it changes: when it turns false the dialog closes (`SubjectGone`), so
   * nothing stays open, and the keys held back, with nothing shown. A thread's delete dialog holds while the thread is
   * listed.
   */
  readonly holds?: Accessor<boolean>;
}

export interface DialogsService {
  /** The open dialog's id; one at a time. Dialog plugins show themselves when theirs is current. */
  readonly current: Accessor<string | undefined>;
  /** The dialog showing, with what it is about and its opening's `seq` (`DialogState`). */
  readonly state: Accessor<DialogState>;
  /**
   * Opens dialog `id` in place of whichever shows, as a new opening (a new `seq`), even when it shows already.
   * `undefined` closes whichever shows.
   */
  readonly open: (id: string | undefined, opening?: DialogOpening) => void;
  /** Closes the opening `seq` while it shows: a dialog's own Cancel, which leaves a dialog opened since alone. */
  readonly close: (seq: number) => void;
}

/**
 * Dialogs over one state, for a plugin providing `Dialogs` (`frame.dialogs`) and for tests. Made in a plugin's setup,
 * it ends with it: the state, and what watches an opening's subject.
 */
export const createDialogs = (): DialogsService => {
  const owner = currentOwner();
  const shown = owner === undefined ? state<DialogState>(DialogClosed) : stateOf<DialogState>(owner, DialogClosed);
  const move = (next: DialogMove) => set(shown, (now) => dialogMoved(now, next));
  let seq = 0;
  /** The showing opening's `holds`, by its `seq`: not part of the state, which carries data only. */
  let watched: { readonly seq: number; readonly holds: Accessor<boolean> } | undefined;
  effect(() => {
    const now = get(shown);
    // An opening that no longer shows is not watched: its `holds` goes with it.
    if (now._tag !== "Open" || watched?.seq !== now.seq) return void (watched = undefined);
    if (!watched.holds()) untrack(() => move({ _tag: "SubjectGone", seq: now.seq }));
  });
  return {
    current: () => {
      const now = get(shown);
      return now._tag === "Open" ? now.id : undefined;
    },
    state: () => get(shown),
    open: (id, opening = {}) => {
      if (id === undefined) return move({ _tag: "Dismissed" });
      const at = ++seq;
      watched = opening.holds === undefined ? undefined : { seq: at, holds: opening.holds };
      move({ _tag: "Opened", id, subject: opening.subject, seq: at });
    },
    close: (at) => move({ _tag: "Dismissed", seq: at }),
  };
};
