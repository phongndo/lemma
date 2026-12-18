import { dialogOpen } from "@lemma/frame";
import type { DialogsService } from "@lemma/frame";
import type { SessionInfo } from "@lemma/sessions";
import { DeleteThreadsDialog } from "@lemma/threads";
import type { ThreadsService } from "@lemma/threads";
import { memo, view } from "@lemma/web";
import type { Accessor, WebPluginContext } from "@lemma/web";

/** Settings › Archived's delete dialog, as `Dialogs` names it. */
export const DELETE_DIALOG = "archived-page.delete";

/**
 * Asks before deleting archived threads for good, in a dialog of the app's (`Dialogs`). Its subject is the ids it was
 * opened about. One deleted or unarchived meanwhile drops out, and the dialog closes when none is left.
 */
export const makeDeleteThreads = (deps: {
  readonly plugin: Pick<WebPluginContext<unknown>, "action">;
  readonly threads: ThreadsService;
  readonly dialogs: DialogsService;
  /** The threads the page shows: the dialog says how many of those it asks about are out of sight. */
  readonly shown: Accessor<readonly SessionInfo[]>;
}) => {
  const { plugin, threads, dialogs, shown } = deps;
  const listed = memo(() => new Map(threads.list().map((session) => [session.id, session])));
  /** The threads of `ids` still archived. */
  const archived = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const session = listed().get(id);
      return session?.archived === true ? [session] : [];
    });
  return {
    ask: (ids: readonly string[]) => dialogs.open(DELETE_DIALOG, { subject: ids, holds: () => archived(ids).length > 0 }),
    Layer: view("ArchivedDelete", (h) => {
      const open = dialogOpen(dialogs.state(), DELETE_DIALOG);
      const sessions = open === undefined ? [] : archived(open.subject as readonly string[]);
      if (open === undefined || sessions.length === 0) return null;
      // The selection outlives the search, so some may be out of sight: the dialog says so, as the toolbar does, before they go.
      const seen = new Set(shown().map((session) => session.id));
      const hidden = sessions.filter((session) => !seen.has(session.id)).length;
      // Each opening draws afresh.
      return DeleteThreadsDialog(h, { key: `delete-${open.seq}`, props: { plugin, threads, sessions, hidden, close: () => dialogs.close(open.seq) } });
    }),
  };
};
