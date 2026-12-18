import { dialogOpen } from "@lemma/frame";
import type { DialogsService } from "@lemma/frame";
import { DeleteThreadsDialog } from "@lemma/threads";
import type { ThreadsService } from "@lemma/threads";
import { view } from "@lemma/web";
import type { WebPluginContext } from "@lemma/web";

/** The palette's Delete thread dialog, as `Dialogs` names it. */
export const DELETE_DIALOG = "thread.delete";

/**
 * The palette's Delete thread, which asks about the open thread in a dialog of the app's (`Dialogs`): one at a time,
 * and keys held back while it shows. The dialog's subject is the thread's id, fixed as it opens; it closes when that
 * thread is deleted elsewhere.
 */
export const makeDeleteThread = (deps: {
  readonly plugin: Pick<WebPluginContext<unknown>, "action">;
  readonly threads: ThreadsService;
  readonly dialogs: DialogsService;
}) => {
  const { plugin, threads, dialogs } = deps;
  const listed = (id: string) => threads.list().find((session) => session.id === id);
  return {
    ask: () => {
      const id = threads.activeId();
      if (id === undefined) return;
      dialogs.open(DELETE_DIALOG, { subject: id, holds: () => listed(id) !== undefined });
    },
    Layer: view("DeleteThreadDialog", (h) => {
      const open = dialogOpen(dialogs.state(), DELETE_DIALOG);
      const session = open === undefined ? undefined : listed(open.subject as string);
      if (open === undefined || session === undefined) return null;
      // Each opening draws afresh.
      return DeleteThreadsDialog(h, { key: `delete-${open.seq}`, props: { plugin, threads, sessions: [session], close: () => dialogs.close(open.seq) } });
    }),
  };
};
