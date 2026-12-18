import { tildePath, relativeTime } from "@lemma/web/format";
import { createNow } from "@lemma/web/now";
import { WorkspaceChannels } from "@lemma/workspace";
import type { Worktree } from "@lemma/workspace";
import { folderName, ProjectActions, Workspace, WorkspaceActionIds, WorktreeActions } from "@lemma/workspace/web";
import { Actions } from "@lemma/actions";
import { ActionMenu, dialogOpen, Dialogs, Layers, menuActions } from "@lemma/frame";
import { Settings, SettingsGroups, SettingsSections } from "@lemma/settings";
import type { SettingsEntry, SettingsGroup } from "@lemma/settings";
import { Threads, threadCount } from "@lemma/threads";
import { Client, Contained, defineWebPlugin, effect, get, local, memo, on, owned, peek, ref, set, ownSignal, Slots, untrack, view } from "@lemma/web";
import type { Content, LiveH, SlotItem, SlotsService, ClientService, WebPluginContext } from "@lemma/web";
import type { ThreadsService } from "@lemma/threads";
import type { WorkspaceService } from "@lemma/workspace/web";
import { CopyButton, Dialog, FolderIcon, FolderPlusIcon, PenSquareIcon, MoreIcon, Popover, Segmented, SettingRow, TrashIcon, iconView } from "@lemma/look";
import { initialOf, projectStats, threadsIn, worktreeRows } from "./model.ts";
import type { ProjectStats, WorktreeRow } from "./model.ts";
import styles from "./projects-page.css?inline";

const SECTION = "projects";
const DELETE_DIALOG = "projects-page.delete";

/** Asks before deleting a project's threads, saying what goes and what stays. */
const DeleteProjectDialog = view<{ client: ClientService; threads: ThreadsService; workspace: WorkspaceService; cwd: string; close: () => void }>(
  "DeleteProjectDialog",
  (h, props) => {
    const { threads, workspace } = props;
    const inProject = threadsIn(threads.list(), props.cwd, workspace.projectOf);
    const archived = inProject.filter((session) => session.archived === true).length;
    const running = inProject.filter((session) => threads.running().includes(session.id)).length;
    const remove = () => {
      // A running thread cannot be deleted; it is left, and keeps the project listed.
      for (const session of inProject) if (!threads.running().includes(session.id)) void threads.remove(session.id);
      if (running === 0) workspace.remove(props.cwd);
      props.close();
    };
    return Dialog(h, {
      title: `Delete ${workspace.projectName(props.cwd)}?`,
      onClose: props.close,
      class: "delete-project-dialog",
      footer: [
        h.button
          .class("button")
          .attr("data-autofocus", "")
          .on("click", () => (props.close(), undefined))
          .children("Cancel"),
        h.button
          .class("button", "button-danger")
          .on("click", () => (remove(), undefined))
          .children(inProject.length === 0 ? "Delete project" : `Delete ${threadCount(inProject.length - running)}`),
      ],
      children: [
        h.p
          .class("dialog-detail")
          .children(
            ...(inProject.length > 0
              ? [
                  `This permanently deletes ${threadCount(inProject.length)} in `,
                  h.code(tildePath(props.cwd, props.client.info()?.home)),
                  `${archived > 0 ? `, ${archived} of them archived` : ""}, and removes the project from your list. It cannot be undone.`,
                ]
              : ["It has no threads; it leaves your projects until you start a thread in it or add it again."]),
          ),
        h.p
          .class("dialog-detail", "muted")
          .children(
            "The project's folder is not touched. Worktrees Lemma made for its threads may go with them, unless they hold uncommitted work; their branches stay.",
          ),
        running > 0
          ? h.p
              .class("dialog-detail", "delete-project-running")
              .children(
                `${threadCount(running)} still running ${running === 1 ? "is" : "are"} kept; stop ${running === 1 ? "it" : "them"} to delete the project.`,
              )
          : null,
      ],
    });
  },
);

/** A project's mark: its initial on a tile. */
const mark = (h: LiveH, name: string, large = false): Content =>
  h.span
    .class("project-mark", large && "large")
    .attr("aria-hidden", "true")
    .children(initialOf(name));

/** What a project holds, in a line: its threads, those running and archived, and when it was last used. */
function statsLine(stats: ProjectStats, now: number): string {
  if (stats.threads === 0) return "No threads yet";
  return [
    threadCount(stats.threads),
    ...(stats.running > 0 ? [`${stats.running} running`] : []),
    ...(stats.archived > 0 ? [`${stats.archived} archived`] : []),
    ...(stats.lastActive === undefined ? [] : [`active ${relativeTime(stats.lastActive, now)}`]),
  ].join(" · ");
}

interface Deps {
  readonly client: ClientService;
  readonly threads: ThreadsService;
  readonly workspace: WorkspaceService;
  readonly slots: SlotsService;
  readonly plugin: Pick<WebPluginContext<unknown>, "action">;
  /** The project shown, and choosing another. */
  readonly current: () => string | undefined;
  readonly choose: (cwd: string) => void;
  readonly path: (cwd: string) => string;
  readonly stats: (cwd: string) => ProjectStats;
  readonly now: () => number;
  /** Adding a project, while a plugin offers it. */
  readonly addAction: () => { readonly run: () => unknown } | undefined;
}

interface MergedGroup {
  readonly title?: string;
  readonly rows: { readonly item: SlotItem<SettingsGroup>; readonly entry: SettingsEntry }[];
}

/**
 * The section's groups from every plugin, in order, for the project shown; groups with the same title merge. Each
 * row keeps the group it came from, so it is drawn as the plugin's that added it.
 */
const mergeGroups = (slots: SlotsService): MergedGroup[] => {
  const merged: { title?: string; rows: MergedGroup["rows"] }[] = [];
  for (const group of slots.list(SettingsGroups)) {
    if (group.section !== SECTION) continue;
    const rows = group.entries().map((entry) => ({ item: group, entry }));
    const same = merged.find((candidate) => candidate.title === group.title);
    if (same === undefined) merged.push({ ...(group.title === undefined ? {} : { title: group.title }), rows });
    else same.rows.push(...rows);
  }
  return merged.filter((group) => group.rows.length > 0);
};

/** The merged groups, each a section of its rows. */
const drawGroups = (h: LiveH, groups: readonly MergedGroup[]): Content[] =>
  groups.map((group, index) =>
    h.section
      .key(group.title ?? `untitled-${index}`)
      .class("settings-group")
      .children(
        group.title ? h.h3.class("settings-group-title").children(group.title) : null,
        h.div.class("settings-rows").children(group.rows.map(({ item, entry }) => Contained(h, { slot: SettingsGroups, item, component: entry.view }))),
      ),
  );

/** The project chosen: its mark, name, and where it is, what it holds, a new thread in it, then its settings. */
const Detail = view<{ deps: Deps; cwd: string }>("ProjectDetail", (h, props, model) => {
  const { deps, cwd } = props;
  // Asked again only when what the groups read changes, not with each draw of the head (its clock, its stats).
  const groups = owned(model, "groups", () => memo(() => mergeGroups(deps.slots)));
  const name = deps.workspace.projectName(cwd);
  const newThread = deps.plugin.action("new thread", () => deps.threads.newThread(cwd));
  return h.div.class("project-detail").children(
    h.header.class("project-head").children(
      mark(h, name, true),
      h.div
        .class("project-head-text")
        .children(
          h.h2.class("tw:truncate").children(name),
          h.div
            .class("project-head-path")
            .children(h.code.class("tw:truncate").attr("data-tip", cwd).children(deps.path(cwd)), CopyButton(h, { text: cwd, label: "Copy path" })),
          h.span.class("project-head-stats").children(statsLine(deps.stats(cwd), deps.now())),
        ),
      h.button
        .class("button", "small")
        .on("click", () => (newThread(), undefined))
        .children(PenSquareIcon(h), " New thread"),
    ),
    ...drawGroups(h, groups()),
  );
});

/** Every project beside the one chosen; none yet, a way to add one. */
const ProjectsPage = view<{ deps: Deps }>("ProjectsPage", (h, props) => {
  const { deps } = props;
  if (deps.workspace.projects().length === 0) {
    const action = deps.addAction();
    return h.div.class("projects-empty").children(
      FolderIcon(h),
      h.h2("No projects yet"),
      h.p.class("muted").children("A project is a folder on the host that threads work in. It shows here once a thread starts in it, or once you add it."),
      action === undefined
        ? null
        : h.button
            .class("button")
            .on("click", () => (action.run(), undefined))
            .children(FolderPlusIcon(h), " Add project"),
    );
  }
  const current = deps.current();
  return h.div.class("projects").children(
    h.nav
      .class("projects-list")
      .attr("aria-label", "Projects")
      .children(
        deps.workspace.projects().map((cwd) => {
          const stats = deps.stats(cwd);
          return h.button
            .key(cwd)
            .class("project-item")
            .attrs({ type: "button", "aria-current": current === cwd ? "true" : undefined, "data-tip": deps.path(cwd) })
            .on("click", () => (deps.choose(cwd), undefined))
            .children(
              mark(h, deps.workspace.projectName(cwd)),
              h.span
                .class("project-item-text")
                .children(
                  h.span.class("project-item-name", "tw:truncate").children(deps.workspace.projectName(cwd)),
                  h.span.class("project-item-path", "tw:truncate").children(deps.path(cwd)),
                ),
              stats.running > 0 ? h.span.class("project-item-running").attr("aria-label", `${stats.running} running`) : null,
              h.span.class("project-item-count").attr("aria-label", threadCount(stats.threads)).children(String(stats.threads)),
            );
        }),
      ),
    h.div.class("projects-detail").children(current === undefined ? null : Detail(h, { key: current, props: { deps, cwd: current } })),
  );
});

/**
 * The project's name, saved when the field is left: Enter leaves it, and Escape puts back the saved name first. What
 * is typed is a draft of the row's own until then.
 */
const NameRow = view<{ workspace: WorkspaceService; cwd: string }>("ProjectNameRow", (h, props, model) => {
  const { workspace, cwd } = props;
  const draft = local<string | undefined>(model, "draft", undefined);
  const saved = () => workspace.projectSettings(cwd).name ?? "";
  return SettingRow(h, {
    title: "Name",
    description: "Shown in the sidebar, the header, and the project picker. Blank uses the folder's name.",
    children: h.input
      .class("field", "project-name")
      .attrs({ "aria-label": "Project name", placeholder: folderName(cwd) })
      .prop("value", get(draft) ?? saved())
      .on("input", ({ value }) => (set(draft, value), undefined))
      .onMount(
        ref<HTMLInputElement>((input) => {
          const keydown = (event: KeyboardEvent) => {
            if (event.key === "Enter") input.blur();
            if (event.key === "Escape") {
              set(draft, undefined);
              input.blur();
            }
          };
          const blur = () => {
            workspace.configureProject(cwd, { name: peek(draft) ?? saved() });
            set(draft, undefined);
          };
          input.addEventListener("keydown", keydown);
          input.addEventListener("blur", blur);
          return () => {
            input.removeEventListener("keydown", keydown);
            input.removeEventListener("blur", blur);
          };
        }),
      ),
  });
});

/**
 * Settings › Projects: every project in a list beside the one chosen, which shows where it is, what it holds, a new
 * thread in it, and its settings: its name, how new threads start there, and deleting it. Other plugins add rows for
 * the project chosen to the section's groups.
 */
export default defineWebPlugin({
  id: "workspace.projects",
  styles,
  requires: { client: Client, threads: Threads, workspace: Workspace, settings: Settings, dialogs: Dialogs, slots: Slots },
  setup: ({ client, threads, workspace, settings, dialogs, slots }, plugin) => {
    /** The project chosen, in the address (`?project=<directory>`). */
    const chosen = () => (settings.section() === SECTION ? settings.params().project : undefined);
    const setChosen = (cwd: string) => settings.setParams({ project: cwd });
    /** The project the page shows: the one chosen, while it exists, else the first. */
    const current = memo(() => {
      const pick = chosen();
      return pick !== undefined && workspace.projects().includes(pick) ? pick : workspace.projects()[0];
    });
    // Opening the section without a project in mind shows the one being worked in: a worktree's, its repository.
    effect(
      on(settings.section, (section, previous) => {
        const here = workspace.project();
        if (section === SECTION && previous !== SECTION && chosen() === undefined && here !== undefined && !workspace.isStandalone(here)) setChosen(here);
      }),
    );
    // The dialog's subject is the project, fixed as the person asks. A project listed then closes it as it leaves the
    // list, deleted from another client, say.
    const askDelete = (cwd: string) => {
      const listed = untrack(workspace.projects).includes(cwd);
      dialogs.open(DELETE_DIALOG, { subject: cwd, ...(listed ? { holds: () => workspace.projects().includes(cwd) } : {}) });
    };
    const path = (cwd: string) => tildePath(cwd, client.info()?.home);
    const stats = (cwd: string) => projectStats(threads.list(), threads.running(), cwd, workspace.projectOf);
    // "Active 3m ago" moves on while the page shows.
    const now = createNow(30_000, () => settings.section() === SECTION);
    const addAction = () => slots.get(Actions, WorkspaceActionIds.addProject);
    const deps: Deps = {
      client,
      threads,
      workspace,
      slots,
      plugin,
      current,
      choose: setChosen,
      path,
      stats,
      now,
      addAction,
    };

    slots.add(SettingsSections, {
      id: SECTION,
      order: 25,
      title: "Projects",
      icon: iconView("folder"),
      description: "The folders threads work in, each with its settings and its worktrees.",
      actions: view("ProjectsActions", (h) => {
        const action = addAction();
        return action === undefined
          ? null
          : h.button
              .class("button", "small")
              .on("click", () => (action.run(), undefined))
              .children(FolderPlusIcon(h), " Add project");
      }),
      body: view("ProjectsBody", (h) => ProjectsPage(h, { props: { deps } })),
    });

    /**
     * A settings group about the current project; none while there is no project. Its entries are made once for each
     * project shown, so what changes elsewhere leaves their rows drawn, with focus where it was.
     */
    const group = (id: string, order: number, title: string | undefined, entries: (cwd: string) => SettingsEntry[]) => {
      let made: { readonly cwd: string; readonly entries: SettingsEntry[] } | undefined;
      return slots.add(SettingsGroups, {
        id,
        order,
        section: SECTION,
        ...(title === undefined ? {} : { title }),
        entries: () => {
          const cwd = current();
          if (cwd === undefined) return [];
          if (made?.cwd !== cwd) made = { cwd, entries: entries(cwd) };
          return made.entries;
        },
      });
    };

    group("projects-page.project", 0, "Project", (cwd) => [
      {
        // Read when searched, not while the rows are made, so a rename leaves the row drawn.
        get text() {
          return `project name rename title ${workspace.projectName(cwd)}`;
        },
        view: view("ProjectName", (h) => NameRow(h, { props: { workspace, cwd } })),
      },
    ]);

    group("projects-page.new-threads", 10, "New threads", (cwd) => [
      {
        text: "project new threads start in a new worktree git branch checkout",
        view: view("ProjectWorktreeDefault", (h) => {
          const worktree = workspace.projectSettings(cwd).worktree;
          const value = worktree === undefined ? "default" : worktree ? "on" : "off";
          return SettingRow(h, {
            title: "Start in a new worktree",
            description: `In a git repository, gives each new thread its own branch. Default follows General › New threads (${workspace.worktree().enabled ? "on" : "off"}).`,
            children: Segmented(h, {
              label: "Start in a new worktree",
              value,
              options: [
                { value: "default", label: "Default" },
                { value: "on", label: "Always" },
                { value: "off", label: "Never" },
              ],
              onChange: (next) => workspace.configureProject(cwd, { worktree: next === "default" ? undefined : next === "on" }),
            }),
          });
        }),
      },
    ]);

    // The project's worktrees, as git lists them and as its threads worked in them: asked again when the project changes,
    // and when one of them comes or goes (removed or made again). Each listed is placed, so its menu knows whether it is
    // there to work in or remove, or gone and to restore. An answer for a project no longer shown is dropped.
    const [listed, setListed] = ownSignal<{ readonly project: string; readonly worktrees: readonly Worktree[] } | undefined>(undefined);
    /** Which of the project's worktrees are there, as one string: it changes only when one of them comes or goes. */
    const presence = memo(() => {
      const project = current();
      if (project === undefined) return "";
      const paths = new Set([
        ...threads.list().map((session) => session.cwd),
        ...(listed()?.project === project ? listed()!.worktrees.map((tree) => tree.path) : []),
      ]);
      return [...paths]
        .flatMap((path) => {
          const place = workspace.place(path);
          return place?.worktree === true && place.project === project ? [`${path}:${place.exists}`] : [];
        })
        .sort()
        .join("|");
    });
    let listing = 0;
    effect(
      on(
        () => [current(), settings.section() === SECTION, presence()] as const,
        ([project, shown]) => {
          if (project === undefined || !shown) return;
          const request = ++listing;
          void client.channel.call(WorkspaceChannels.worktrees, { path: project }).then(
            (worktrees) => {
              if (request !== listing) return;
              setListed({ project, worktrees });
              const unplaced = worktrees.filter((tree) => workspace.place(tree.path) === undefined).map((tree) => tree.path);
              void workspace.refreshPlaces(unplaced);
            },
            () => {
              if (request === listing) setListed({ project, worktrees: [] });
            },
          );
        },
      ),
    );
    // A worktree's row is made again only when what it shows changes, so threads changing elsewhere leave it drawn,
    // with its menu open if it was.
    const worktreeEntries = new Map<string, { readonly shows: string; readonly entry: SettingsEntry }>();
    slots.add(SettingsGroups, {
      id: "projects-page.worktrees",
      order: 20,
      section: SECTION,
      title: "Worktrees",
      entries: () => {
        const cwd = current();
        if (cwd === undefined) return [];
        const rows = worktreeRows(listed()?.project === cwd ? listed()!.worktrees : [], threads.list(), workspace.place, cwd);
        for (const path of worktreeEntries.keys()) if (!rows.some((row) => row.path === path)) worktreeEntries.delete(path);
        return rows.map((row) => {
          const shows = JSON.stringify(row);
          const known = worktreeEntries.get(row.path);
          if (known?.shows === shows) return known.entry;
          const entry = worktreeEntry(row);
          worktreeEntries.set(row.path, { shows, entry });
          return entry;
        });
      },
    });
    function worktreeEntry(row: WorktreeRow): SettingsEntry {
      return {
        text: `worktree worktrees branch checkout remove restore clean up ${row.branch ?? ""} ${row.path}`,
        view: view("WorktreeRow", (h) =>
          SettingRow(h, {
            title: row.branch ?? `${folderName(row.path)} (detached)`,
            description: [row.path, row.threads === 0 ? "no threads" : threadCount(row.threads), ...(row.removed ? ["removed"] : [])].join(" · "),
            children: Popover(h, {
              label: `Worktree ${row.branch ?? folderName(row.path)}`,
              trigger: MoreIcon(h),
              triggerClass: "icon-button",
              placement: "bottom-end",
              children: (h, close) =>
                ActionMenu(h, {
                  props: {
                    subject: row.path,
                    control: undefined,
                    slot: WorktreeActions,
                    actions: menuActions(slots, WorktreeActions, row.path),
                    close,
                  },
                }),
            }),
          }),
        ),
      };
    }

    group("projects-page.danger", 90, "Danger zone", (cwd) => [
      {
        text: "project delete remove forget threads",
        view: view("ProjectDelete", (h) => {
          const count = threadsIn(threads.list(), cwd, workspace.projectOf).length;
          return SettingRow(h, {
            title: "Delete project",
            description:
              count === 0
                ? "Removes it from your projects. Its folder is not touched."
                : `Deletes its ${threadCount(count)} for good, archived ones included, and removes it from your projects. Its folder is not touched; worktrees Lemma made for them may go with them.`,
            children: h.button
              .class("button", "small", "button-danger")
              .on("click", () => (askDelete(cwd), undefined))
              .children(TrashIcon(h), " Delete…"),
          });
        }),
      },
    ]);

    slots.add(ProjectActions, {
      id: "projects-page.settings",
      order: 30,
      label: () => "Project settings",
      icon: iconView("gear"),
      run: (cwd) => settings.open(SECTION, { project: cwd }),
    });
    slots.add(Layers, {
      id: DELETE_DIALOG,
      order: 35,
      component: view("DeleteProjectLayer", (h) => {
        const open = dialogOpen(dialogs.state(), DELETE_DIALOG);
        // Each opening draws afresh, and closes only itself.
        return open === undefined
          ? null
          : DeleteProjectDialog(h, {
              key: `delete-${open.seq}`,
              props: { client, threads, workspace, cwd: open.subject as string, close: () => dialogs.close(open.seq) },
            });
      }),
    });
    slots.add(ProjectActions, {
      id: "projects-page.delete",
      order: 90,
      section: true,
      danger: true,
      label: () => "Delete project…",
      icon: iconView("trash"),
      run: askDelete,
    });
    slots.add(Actions, {
      id: "projects-page.open",
      order: 9,
      title: "Project settings",
      category: "Projects",
      keywords: ["folders", "directories", "settings", "manage"],
      icon: iconView("folder"),
      run: () => settings.open(SECTION),
    });
  },
});
