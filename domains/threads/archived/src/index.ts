import type { SessionInfo } from "@lemma/sessions";
import { tildePath } from "@lemma/web/format";
import { typing } from "@lemma/web/keys";
import { createNow } from "@lemma/web/now";
import { Actions } from "@lemma/actions";
import { Dialogs, Layers } from "@lemma/frame";
import { Settings, SettingsSections } from "@lemma/settings";
import { DeleteThreadsDialog, sessionTitle, Threads } from "@lemma/threads";
import { Workspace } from "@lemma/workspace/web";
import { Client, Slots, defineWebPlugin, effect, memo, on, signal, view } from "@lemma/web";
import { iconView } from "@lemma/look";
import { filterArchived, unarchived, withSelection } from "./archived.ts";
import styles from "./archived-page.css?inline";

const SECTION = "archived";
const DELETE_DIALOG = "archived-page.delete";

import { createSelection, makeArchivedPage } from "./page.ts";
import type { Deps } from "./page.ts";
/**
 * Settings › Archived: every archived thread, as a browser's history lists what was visited. It is searched (by title,
 * project, folder, or branch), narrowed to a project, grouped by date, and its threads are opened, or selected and
 * unarchived or deleted together; deleting asks first. The palette (⌘P), not the settings search, finds a thread.
 */
export default defineWebPlugin({
  id: "threads.archived",
  styles,
  requires: { client: Client, threads: Threads, workspace: Workspace, settings: Settings, dialogs: Dialogs, slots: Slots },
  setup: ({ client, threads, workspace, settings, dialogs, slots }, plugin) => {
    const projectOf = (cwd: string) => (workspace.isStandalone(cwd) ? "" : workspace.projectOf(cwd));
    const projectName = (project: string) => (project === "" ? "No project" : workspace.projectName(project));
    const text = (session: SessionInfo) => {
      const branch = workspace.place(session.cwd)?.branch;
      return `${sessionTitle(session)} ${projectName(projectOf(session.cwd))} ${tildePath(session.cwd, client.info()?.home)} ${branch ?? ""}`;
    };
    // "3m ago", and which day's heading a thread is under, move on while the page shows.
    const now = createNow(30_000, () => settings.section() === SECTION);
    const here = (): Readonly<Record<string, string | undefined>> => (settings.section() === SECTION ? settings.params() : {});
    const [deleting, setDeleting] = signal<readonly string[]>([]);
    const askDelete = (ids: readonly string[]) => {
      setDeleting(ids);
      dialogs.open(DELETE_DIALOG);
    };
    const selection = createSelection();
    // Leaving the page drops the selection.
    effect(
      on(
        () => settings.section() === SECTION,
        (open) => open || selection.clear(),
        { defer: true },
      ),
    );
    // It holds archived threads only: one unarchived (here or elsewhere) leaves it, so archiving it again does not bring
    // it back selected, into a bulk delete; one whose unarchiving failed stays, to try again. One the list does not hold
    // (deleted, or the list not loaded yet, as while reconnecting) stays, and counts nowhere it is read.
    effect(() => {
      const gone = unarchived(selection.selected(), threads.list());
      if (gone.length > 0) selection.drop(gone);
    });
    const query = () => here().q ?? "";
    const project = () => here().project;
    const shown = memo(() => filterArchived(threads.list(), { query: query(), project: project() }, projectOf, text));
    /** The threads the delete dialog asks about, still archived: one deleted or unarchived meanwhile drops out. */
    const listed = memo(() => new Map(threads.list().map((session) => [session.id, session])));
    const asked = () =>
      deleting().flatMap((id) => {
        const session = listed().get(id);
        return session?.archived === true ? [session] : [];
      });
    // The selection outlives the search, so some may be out of sight: the dialog says so, as the toolbar does, before they go.
    const hiddenAsked = () => {
      const seen = new Set(shown().map((session) => session.id));
      return asked().filter((session) => !seen.has(session.id)).length;
    };
    const deps: Deps = {
      plugin,
      threads,
      workspace,
      slots,
      now,
      projectOf,
      projectName,
      text,
      query,
      setQuery: (next) => settings.setParams({ q: next === "" ? undefined : next }),
      project,
      // No project is `""`, which the address keeps (`?project=`); none chosen is no key.
      setProject: (next) => settings.setParams({ project: next }),
      shown,
      selection,
      askDelete,
    };
    const showing = () => settings.section() === SECTION;
    // Escape clears the selection before it closes settings, and ⌘A selects every thread shown, wherever focus is on
    // the page but a field, whose ⌘A selects its text: a key with a modifier reaches actions in a field too.
    slots.add(Actions, {
      id: "archived-page.clear-selection",
      title: "Clear the archived threads' selection",
      category: "Settings",
      hidden: true,
      keys: "escape",
      whileTyping: true,
      order: -20,
      when: () => showing() && selection.selected().size > 0,
      run: () => selection.clear(),
    });
    slots.add(Actions, {
      id: "archived-page.select-all",
      title: "Select every archived thread shown",
      category: "Settings",
      hidden: true,
      keys: "mod+a",
      order: -20,
      when: () => showing() && shown().length > 0 && !typing(document.activeElement),
      run: () =>
        selection.settle(
          withSelection(
            selection.selected(),
            shown().map((session) => session.id),
            true,
          ),
          undefined,
        ),
    });

    slots.add(SettingsSections, {
      id: SECTION,
      order: 27,
      title: "Archived",
      icon: iconView("archive"),
      description: "Threads put away without deleting them, to open, unarchive, or delete for good.",
      body: makeArchivedPage(deps),
    });
    slots.add(Layers, {
      id: DELETE_DIALOG,
      order: 35,
      component: view("ArchivedDelete", (h) =>
        dialogs.current() === DELETE_DIALOG
          ? DeleteThreadsDialog(h, { props: { plugin, threads, sessions: asked(), hidden: hiddenAsked(), close: () => dialogs.open(undefined) } })
          : null,
      ),
    });
    slots.add(Actions, {
      id: "archived-page.open",
      order: 10,
      title: "Archived threads",
      category: "Thread",
      keywords: ["archive", "unarchive", "restore", "hidden", "delete", "history", "settings"],
      icon: iconView("archive"),
      run: () => settings.open(SECTION),
    });
  },
});
