import type { SessionInfo } from "@lemma/sessions";

/**
 * Where a prompt goes, worked out once from the thread it was written in (`ThreadsService.send`'s `to`), as it is
 * sent: what shows after that, while a thread is made or moved, does not change it.
 */
export type SendPlan =
  /** The thread `id`, as it is. */
  | { readonly _tag: "Thread"; readonly id: string }
  /** The blank thread `id`, made here, moved to `cwd` first (its own worktree). */
  | { readonly _tag: "Relocate"; readonly id: string; readonly cwd: string }
  /** A new thread in `cwd` (none: the host's directory), gone to while the person is still where it was written. */
  | { readonly _tag: "Create"; readonly cwd: string | undefined }
  /** A new thread in `cwd`, in the background: never gone to. */
  | { readonly _tag: "Background"; readonly cwd: string | undefined };

export interface SendWhere {
  /** The directory it asks for (a worktree of its own), if any. */
  readonly cwd: string | undefined;
  readonly background: boolean;
  /** Where a new thread starts when nothing else says (`Threads.pendingCwd`). */
  readonly pendingCwd: string | undefined;
  /** Nothing is in the thread it was written in, nor on its way there. */
  readonly unsent: boolean;
  /** This tab made the thread it was written in: it is this tab's to move. */
  readonly madeHere: boolean;
}

/**
 * Where a prompt written in `written` (none: the new-thread page with no thread shown, or a thread since deleted)
 * goes. A blank thread's first prompt for another directory moves the thread there when this tab made it; one made
 * elsewhere stays, and a new thread there takes the prompt.
 */
export const planSend = (written: SessionInfo | undefined, where: SendWhere): SendPlan => {
  if (where.background) return { _tag: "Background", cwd: where.cwd ?? written?.cwd ?? where.pendingCwd };
  if (written === undefined) return { _tag: "Create", cwd: where.cwd ?? where.pendingCwd };
  if (where.cwd === undefined || where.cwd === written.cwd || !where.unsent) return { _tag: "Thread", id: written.id };
  return where.madeHere ? { _tag: "Relocate", id: written.id, cwd: where.cwd } : { _tag: "Create", cwd: where.cwd };
};
