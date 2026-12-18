import type { SessionInfo } from "@lemma/sessions";
import { Dialog } from "@lemma/look";
import { view } from "@lemma/web";
import type { WebPluginContext } from "@lemma/web";
import { plural } from "@lemma/web/format";
import { sessionTitle } from "./list.ts";
import type { ThreadsService } from "./threads.ts";

/** How many threads, as words: `1 thread`, `3 threads`. */
export const threadCount = (count: number): string => plural(count, "thread");

export interface DeleteThreadsDialogProps {
  /** The plugin that asks: deleting runs as its `action`, so a failure is its fault. */
  readonly plugin: Pick<WebPluginContext<unknown>, "action">;
  readonly threads: ThreadsService;
  /** What to delete, as it is now: a thread deleted meanwhile is left out by the caller. */
  readonly sessions: readonly SessionInfo[];
  /** How many of them are out of sight (a search hides them), said before they go. */
  readonly hidden?: number;
  readonly close: () => void;
}

/**
 * Asks before deleting threads for good, saying what goes and what stays: everything said and done in them goes, a
 * worktree Lemma made for one may go with it unless it holds uncommitted work, and branches stay. A thread whose turn
 * runs is kept. It asks for many at once (a selection), and for one with no row to ask on (the palette's Delete
 * thread); one row's Delete asks in place instead (`ConfirmDelete` in `@lemma/look`). Draw it as a `Layers` item, with
 * `DeleteThreadsDialog(h, { props })`.
 */
export const DeleteThreadsDialog = view<DeleteThreadsDialogProps>("DeleteThreadsDialog", (h, props) => {
  const runningIds = props.threads.running();
  const running = props.sessions.filter((session) => runningIds.includes(session.id));
  const deletable = props.sessions.filter((session) => !runningIds.includes(session.id));
  const one = props.sessions.length === 1 ? props.sessions[0] : undefined;
  const remove = props.plugin.action("delete threads", () => {
    const ids = deletable.map((session) => session.id);
    props.close();
    return Promise.all(ids.map((id) => props.threads.remove(id)));
  });
  const hidden = props.hidden ?? 0;
  const kept = running.length === 1 ? "it" : "them";
  return Dialog(h, {
    title: one === undefined ? `Delete ${threadCount(props.sessions.length)}?` : `Delete “${sessionTitle(one)}”?`,
    onClose: props.close,
    class: "delete-threads-dialog",
    footer: [
      h.button
        .class("button")
        .attr("data-autofocus", "")
        .on("click", () => (props.close(), undefined))
        .children("Cancel"),
      h.button
        .class("button", "button-danger")
        .prop("disabled", deletable.length === 0)
        .on("click", () => (remove(), undefined))
        .children(one === undefined ? `Delete ${threadCount(deletable.length)}` : "Delete thread"),
    ],
    children: [
      hidden > 0 ? h.p(one !== undefined ? "It is hidden by the search." : `${hidden} of them ${hidden === 1 ? "is" : "are"} hidden by the search.`) : null,
      h.p(
        `${one === undefined ? "This permanently deletes them" : "This permanently deletes it"}, with everything said and done in ${one === undefined ? "them" : "it"}. It cannot be undone.`,
      ),
      h.p
        .class("muted")
        .children(
          one === undefined
            ? "Worktrees Lemma made for them may go with them, unless they hold uncommitted work; their branches stay."
            : "A worktree Lemma made for it may go with it, unless it holds uncommitted work; its branch stays.",
        ),
      running.length > 0
        ? h.p
            .class("tw:text-warn")
            .children(`${threadCount(running.length)} still running ${running.length === 1 ? "is" : "are"} kept; stop ${kept} to delete ${kept}.`)
        : null,
    ],
  });
});
