import { WorkspaceChannels } from "@lemma/workspace";
import type { GitBranch, WorkspaceStatus } from "@lemma/workspace";
import { folderName, ProjectActions, Workspace, WorkspaceActionIds, WorktreeActions } from "@lemma/workspace/web";
import { Actions } from "@lemma/actions";
import { ActionMenu, dialogOpen, Dialogs, Layers } from "@lemma/frame";
import { SectionIds, SettingsGroups } from "@lemma/settings";
import type { SettingsEntry } from "@lemma/settings";
import { ComposerNotices, ThreadCard, Threads, ThreadStart, threadCount } from "@lemma/threads";
import { Client, defineWebPlugin, get, local, Notify, owned, set, Slots, view } from "@lemma/web";
import { copyAndTell } from "@lemma/web/clipboard";
import type { DialogsService } from "@lemma/frame";
import type { ThreadsService } from "@lemma/threads";
import type { ClientService, NotifyService, SlotsService, WebPluginContext } from "@lemma/web";
import type { WorkspaceService } from "@lemma/workspace/web";
import {
  ChatIcon,
  ChevronDownIcon,
  Dialog,
  FolderIcon,
  GitBranchIcon,
  Icon,
  MenuItem,
  Popover,
  RefreshIcon,
  SettingRow,
  Toggle,
  WorktreeIcon,
  iconView,
} from "@lemma/look";
import type { IconName, Placement } from "@lemma/look";
import { plural } from "@lemma/web/format";
import { createLoads, createOps } from "@lemma/web/ops";
import type { Loads, Ops } from "@lemma/web/ops";
import styles from "./workspace-bar.css?inline";

const REMOVE_DIALOG = "workspace-bar.remove-worktree";

interface Deps {
  readonly client: ClientService;
  readonly threads: ThreadsService;
  readonly workspace: WorkspaceService;
  readonly notify: NotifyService;
  readonly slots: SlotsService;
  readonly dialogs: DialogsService;
  /** The plugin's handle: what its components start is its own. */
  readonly plugin: Pick<WebPluginContext<unknown>, "action">;
  /** Asks before removing the worktree at a path. */
  readonly askRemove: (path: string) => void;
  /** Each folder's branches, as last listed: a menu shows only the folder's it is for. */
  readonly branches: Loads<string, readonly GitBranch[]>;
  /** A branch switch under way, by the folder it switches. */
  readonly switching: Ops<string, string>;
}

/**
 * Where a thread works within its project, a git repository: its own checkout (`local`), a worktree it starts on its
 * first prompt (`new`, a new thread's), or a worktree (`worktree`, also one removed since). Undefined outside git, and
 * for a thread of its own.
 */
type Where = "local" | "new" | "worktree";

const whereOf = (deps: { readonly threads: ThreadsService; readonly workspace: WorkspaceService }): Where | undefined => {
  const { threads, workspace } = deps;
  const dir = workspace.workingDir();
  if (dir === undefined || workspace.isStandalone(dir)) return undefined;
  const git = workspace.status()?.git;
  if (workspace.place(dir)?.worktree === true || git?.worktreeOf !== undefined) return "worktree";
  if (git === undefined) return undefined;
  // Only a thread not yet started goes on to a new worktree: one started works where it is.
  return threads.blank() && workspace.newWorktree() ? "new" : "local";
};

/** How each place is shown: its icon and name, on the start line and in the thread card. */
const WHERE: Record<Where, { readonly label: string; readonly icon: IconName }> = {
  local: { label: "Local", icon: "laptop" },
  new: { label: "New worktree", icon: "worktree" },
  worktree: { label: "Worktree", icon: "worktree" },
};

/** The worktrees of `project` its threads work in, most recently used first, with how many threads each has. */
const worktreesIn = (deps: Deps, project: string): { readonly path: string; readonly branch: string; readonly threads: number }[] => {
  const { threads, workspace } = deps;
  const found = new Map<string, { branch: string; threads: number; at: number }>();
  for (const session of threads.list()) {
    const place = workspace.place(session.cwd);
    if (session.archived === true || session.lastSeq === 0 || place === undefined || !place.worktree || !place.exists || place.project !== project) continue;
    const known = found.get(session.cwd);
    found.set(session.cwd, {
      branch: place.branch ?? folderName(session.cwd),
      threads: (known?.threads ?? 0) + 1,
      at: Math.max(known?.at ?? 0, session.updatedAt),
    });
  }
  return [...found.entries()].sort(([, a], [, b]) => b.at - a.at).map(([path, { branch, threads: count }]) => ({ path, branch, threads: count }));
};

/**
 * The thread card's row for an open thread's project (`ThreadCard`), or that it is a thread of its own; its menu is
 * the project's (`ProjectActions`). Fixed since the thread began.
 */
const ProjectRow = view<{ deps: Deps }>("ProjectRow", (h, props) => {
  const { workspace, slots } = props.deps;
  const dir = workspace.workingDir() ?? "";
  const project = workspace.project() ?? dir;
  if (workspace.isStandalone(dir))
    return h.div
      .class("menu-item")
      .attr("data-tip", "A thread of its own, in no project")
      .children(h.span.class("menu-check").children(ChatIcon(h)), h.span.class("menu-label").children("No project"));
  const actions = () => slots.list(ProjectActions).filter((action) => action.when?.(project) ?? true);
  return Popover(h, {
    label: "Project",
    tip: project,
    triggerClass: "menu-item",
    placement: "bottom-end",
    disabled: actions().length === 0,
    trigger: [
      h.span.class("menu-check").children(FolderIcon(h)),
      h.span.class("menu-label").children(workspace.projectName(dir)),
      // A worktree gone says so in its own row.
      h.span
        .class("menu-hint", "workspace-warning")
        .children(workspace.status()?.exists === false && workspace.place(dir)?.worktree !== true ? "folder not found" : ""),
    ],
    children: (h, close) => ActionMenu(h, { props: { subject: project, control: undefined, slot: ProjectActions, actions: actions(), close } }),
  });
});

/**
 * The thread card's row for where in its project an open thread works: its local checkout, or a worktree, whose menu
 * is the worktree's (`WorktreeActions`), and which says when it has been removed.
 */
const WhereRow = view<{ deps: Deps }>("WhereRow", (h, props) => {
  const { workspace, slots, notify, plugin } = props.deps;
  const dir = workspace.workingDir() ?? "";
  const at = whereOf(props.deps);
  if (at === undefined) return null;
  const gone = workspace.status()?.exists === false || workspace.place(dir)?.exists === false;
  const actions = () => slots.list(WorktreeActions).filter((action) => action.when?.(dir) ?? true);
  const copyPath = plugin.action("copy the path", () => copyAndTell(notify, dir));
  return Popover(h, {
    label: at === "worktree" ? "Worktree" : "Local checkout",
    tip: at === "worktree" ? `A worktree of ${workspace.projectName(dir)}, at ${dir}` : `The project's own checkout, at ${dir}`,
    triggerClass: "menu-item",
    placement: "bottom-end",
    trigger: [
      h.span.class("menu-check").children(Icon(h, { name: WHERE[at].icon })),
      h.span.class("menu-label").children(at === "worktree" ? "Worktree" : "Local checkout"),
      h.span.class("menu-hint", gone && "workspace-warning").children(gone ? (at === "worktree" ? "removed" : "folder not found") : ""),
    ],
    children: (h, close) =>
      at === "worktree"
        ? ActionMenu(h, { props: { subject: dir, control: undefined, slot: WorktreeActions, actions: actions(), close } })
        : MenuItem(h, { label: "Copy path", icon: "copy", close, run: copyPath }),
  });
});

/** A long branch name with its middle left out, as `backup/main-befo…014-021326`: both ends say which it is. */
const shortened = (name: string, max = 32): string => {
  if (name.length <= max) return name;
  const head = Math.ceil((max - 1) * 0.55);
  return `${name.slice(0, head)}…${name.slice(name.length - (max - 1 - head))}`;
};

/**
 * A new chat's start line (`ThreadStart`): its project; where in it the chat works, in a git repository (its local
 * checkout, a new worktree, or a worktree another thread works in); and the git branch it works on, or a new worktree
 * starts from. All chosen before it starts, and fixed once the first prompt is sent, when the thread card shows them.
 */
const WorkspaceStart = view<{ deps: Deps }>("WorkspaceStart", (h, props) => {
  const { workspace } = props.deps;
  if (workspace.workingDir() === undefined) return null;
  const git = workspace.status()?.git;
  return [
    ProjectPicker(h, { props: { deps: props.deps } }),
    WherePicker(h, { props: { deps: props.deps } }),
    // A thread of its own, in no project, has no branch to choose.
    !workspace.isStandalone(workspace.workingDir() ?? "") && git !== undefined
      ? BranchPicker(h, { props: { deps: props.deps, git, onChanged: workspace.setStatus, variant: "chip", placement: "bottom" } })
      : null,
    workspace.status()?.exists === false ? h.span.class("workspace-warning").children("Folder not found on the host") : null,
  ];
});

/** A new chat's project: the projects (never a worktree, which is a place in one), no project, or one to add. */
const ProjectPicker = view<{ deps: Deps }>("ProjectPicker", (h, props) => {
  const { threads, workspace, slots, plugin } = props.deps;
  if (!threads.blank()) return null;
  const current = workspace.project() ?? "";
  const addProject = () => slots.get(Actions, WorkspaceActionIds.addProject);
  const standalone = workspace.isStandalone(current);
  const newStandalone = plugin.action("start a chat in no project", () => workspace.newStandalone());
  const pick = plugin.action("start the chat in the project picked", (path: string) => threads.newThread(path, { inPlace: true }));
  return Popover(h, {
    label: "Project",
    tip: standalone ? "A thread of its own, in no project" : current,
    trigger: [
      ...(standalone
        ? [ChatIcon(h), h.span.class("strip-label").children("No project")]
        : [FolderIcon(h), h.span.class("strip-label").children(workspace.projectName(current))]),
      ChevronDownIcon(h),
    ],
    triggerClass: "strip-chip start-chip",
    placement: "bottom",
    menuClass: "project-menu",
    children: (h, close) => {
      const action = addProject();
      return [
        h.div.class("menu-section").children("Project"),
        ...workspace.projects().map((path) =>
          MenuItem(
            h,
            {
              label: workspace.projectName(path),
              hint: path.slice(0, path.length - folderName(path).length - 1),
              checked: path === current,
              close,
              run: () => {
                // Picked again from one of its worktrees, it goes back to the project's own checkout.
                if (path !== workspace.workingDir()) pick(path);
              },
            },
            { key: path },
          ),
        ),
        MenuItem(h, { label: "No project", hint: "a thread of its own", icon: "chat", checked: standalone, close, run: newStandalone }, { key: "standalone" }),
        action === undefined ? null : MenuItem(h, { label: "Add project…", icon: "folder-plus", close, run: () => action.run() }, { key: "add" }),
      ];
    },
  });
});

/**
 * Where in a git project a new chat works: its local checkout as it is, a new worktree on a branch of its own (named
 * from the first prompt), or a worktree its other threads work in, to go on there.
 */
const WherePicker = view<{ deps: Deps }>("WherePicker", (h, props) => {
  const { threads, workspace, plugin } = props.deps;
  const at = threads.blank() ? whereOf(props.deps) : undefined;
  if (at === undefined) return null;
  const project = workspace.project() ?? "";
  const dir = workspace.workingDir() ?? "";
  /** The project's own branch, for its Local item: known from its threads, or asked as the menu opens. */
  const localBranch = () => {
    const branch = workspace.place(project)?.branch;
    return branch === undefined ? "" : (branch ?? "detached");
  };
  const go = plugin.action("move the chat to where was picked", async (path: string, newWorktree?: boolean) => {
    if (path !== dir) await threads.newThread(path, { inPlace: true });
    if (newWorktree !== undefined) workspace.setWorktree(newWorktree);
  });
  return Popover(h, {
    label: "Where to work",
    tip:
      at === "local"
        ? `In ${folderName(project)} as it is`
        : at === "new"
          ? "In a new worktree: its own checkout, on a new branch named from your first message, so its changes stay apart"
          : `In the worktree at ${dir}`,
    trigger: [
      Icon(h, { name: WHERE[at].icon }),
      // Which worktree, its branch says beside it.
      h.span.class("strip-label").children(WHERE[at].label),
      ChevronDownIcon(h),
    ],
    triggerClass: "strip-chip start-chip",
    placement: "bottom",
    menuClass: "where-menu",
    onOpen: plugin.action("ask where the project is", () => workspace.refreshPlaces([project])),
    children: (h, close) => {
      const worktrees = worktreesIn(props.deps, project);
      return [
        h.div.class("menu-section").children("Work in"),
        MenuItem(
          h,
          {
            label: WHERE.local.label,
            hint: localBranch(),
            icon: WHERE.local.icon,
            checked: at === "local",
            tip: `The project's own checkout, ${project}, as it is: changes there are the ones you see`,
            close,
            run: () => go(project, false),
          },
          { key: "local" },
        ),
        MenuItem(
          h,
          {
            label: WHERE.new.label,
            hint: "new branch",
            icon: WHERE.new.icon,
            checked: at === "new",
            tip: "A checkout of its own, on a new branch named from your first message, so this thread's changes stay apart",
            close,
            run: () => go(project, true),
          },
          { key: "new" },
        ),
        ...(worktrees.length > 0
          ? [
              h.div.class("menu-sep"),
              h.div.class("menu-section").children("Worktrees"),
              h.div.class("menu-list", "where-list").children(
                worktrees.map((tree) =>
                  MenuItem(
                    h,
                    {
                      label: shortened(tree.branch),
                      hint: threadCount(tree.threads),
                      icon: "git-branch",
                      checked: tree.path === dir,
                      tip: `Go on in ${tree.path}`,
                      close,
                      run: () => go(tree.path),
                    },
                    { key: tree.path },
                  ),
                ),
              ),
            ]
          : []),
      ];
    },
  });
});

interface BranchPickerProps {
  readonly deps: Deps;
  readonly git: NonNullable<WorkspaceStatus["git"]>;
  readonly onChanged: (status: WorkspaceStatus) => void;
  /** The start line's chip, or the thread card's row (`menu-item`, its counts as its hint). */
  readonly variant: "chip" | "row";
  readonly placement: Placement;
}

const BranchPicker = view<BranchPickerProps>("BranchPicker", (h, props, model) => {
  const { client, threads, workspace, notify, plugin } = props.deps;
  const workingDir = workspace.workingDir;
  /** The folder this draw is for: its branches are the ones listed, and the one a pick switches. */
  const dir = workingDir();
  const queryState = local(model, "query", "");
  const listing = dir === undefined ? undefined : props.deps.branches.of(dir);
  const branches = () => (dir === undefined ? [] : (props.deps.branches.value(dir) ?? []));
  const query = () => get(queryState);
  const switching = dir !== undefined && props.deps.switching.of(dir)?._tag === "Running";
  // Switching branches under a running turn would change files the agent is editing.
  const busyHere = threads.running().some((id) => threads.list().find((session) => session.id === id)?.cwd === dir);

  const load = async () => {
    set(queryState, "");
    // The folder shown as the menu opens: a list that arrives later is filed under it, whatever shows then.
    const path = workingDir();
    if (path === undefined) return;
    try {
      await props.deps.branches.load(path, () => client.channel.call(WorkspaceChannels.branches, { path }));
    } catch (error) {
      notify.report(error, "Could not list branches");
    }
  };
  const filtered = () => {
    const needle = query().trim().toLowerCase();
    return needle === "" ? branches() : branches().filter((branch) => branch.name.toLowerCase().includes(needle));
  };
  /** A new chat headed for a new worktree: the menu picks the branch it starts from instead of switching. */
  const baseMode = threads.blank() && workspace.newWorktree();
  const base = workspace.worktree().base ?? props.git.branch ?? undefined;
  const canCreate = () => {
    if (baseMode) return false;
    const name = query().trim();
    // `x` matching a remote `origin/x` checks that out instead of creating a new branch.
    return name !== "" && !branches().some((branch) => branch.name === name || (branch.remote && branch.name.slice(branch.name.indexOf("/") + 1) === name));
  };

  /** Switches the folder this draw is for, one switch at a time there; its status applies while that folder shows. */
  const checkout = async (branch: string, create: boolean) => {
    const path = dir;
    if (path === undefined || props.deps.switching.of(path)?._tag === "Running") return;
    try {
      const changed = await props.deps.switching.run(path, branch, () =>
        client.channel.call(WorkspaceChannels.checkout, create ? { path, branch, create: true } : { path, branch }),
      );
      if (workingDir() === path) props.onChanged(changed);
    } catch (error) {
      notify.report(error, `Could not switch to ${branch}`);
    }
  };

  const here = props.git.branch ?? `detached ${props.git.head ?? ""}`.trim();
  /** The remote a new worktree can start from: the current branch's, else `origin`. */
  const remote = props.git.upstream?.split("/")[0] ?? "origin";
  /** What a new worktree starts from: the base branch, or its remote version when it starts from the remote. */
  const from = () => {
    const branch = base ?? here;
    return workspace.fromRemote() && !branch.startsWith(`${remote}/`) ? `${remote}/${branch}` : branch;
  };
  const label = baseMode ? `from ${from()}` : here;
  /** A branch picked in the menu, which has closed. */
  const choose = (branch: GitBranch) => {
    if (baseMode) return workspace.setWorktreeBase(branch.current ? undefined : branch.name);
    if (branch.current) return;
    if (branch.worktree === undefined) return void checkout(branch.name, false);
    // git keeps a branch in one worktree at a time; go to where it is instead.
    if (threads.blank()) void threads.newThread(branch.worktree, { inPlace: true });
    else notify.toast({ level: "info", message: `${branch.name} is checked out in the worktree at ${branch.worktree}` });
  };
  /** The row's hint: uncommitted changes, and how far it is ahead of and behind its upstream. */
  const counts = [
    props.git.changes > 0 ? `${props.git.changes} changed` : undefined,
    props.git.ahead > 0 ? `↑${props.git.ahead}` : undefined,
    props.git.behind > 0 ? `↓${props.git.behind}` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const checked = (branch: GitBranch) => (baseMode ? branch.name === base : branch.current);
  const title = [
    props.git.branch === null ? "Detached HEAD" : `On ${props.git.branch}`,
    props.git.changes > 0 ? plural(props.git.changes, "uncommitted change") : "clean",
    props.git.upstream === undefined ? undefined : `${props.git.ahead} ahead, ${props.git.behind} behind ${props.git.upstream}`,
    busyHere ? "Branch switching waits for the running turn" : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const shown = switching ? "Switching…" : label;

  const trigger =
    props.variant === "chip"
      ? [
          GitBranchIcon(h),
          h.span.class("strip-label").children(shown),
          ...(baseMode
            ? []
            : [
                props.git.changes > 0
                  ? h.span.class("strip-dirty").attr("aria-label", `${props.git.changes} uncommitted changes`).children(String(props.git.changes))
                  : null,
                props.git.ahead > 0 ? h.span.class("strip-count").children(`↑${props.git.ahead}`) : null,
                props.git.behind > 0 ? h.span.class("strip-count").children(`↓${props.git.behind}`) : null,
              ]),
        ]
      : [h.span.class("menu-check").children(GitBranchIcon(h)), h.span.class("menu-label").children(shown), h.span.class("menu-hint").children(counts)];

  return Popover(h, {
    label: baseMode ? "Worktree base branch" : "Git branch",
    tip: baseMode ? "The branch the new worktree starts from; the worktree gets a new branch of its own, named from your first message" : title,
    disabled: busyHere || switching,
    triggerClass: props.variant === "row" ? "menu-item" : "strip-chip start-chip",
    placement: props.placement,
    menuClass: "branch-menu",
    onOpen: plugin.action("load branches", () => load()),
    trigger,
    children: (h, close) => [
      h.input
        .class("menu-search")
        .attrs({
          placeholder: baseMode ? "Search branches" : "Find or create a branch",
          "aria-label": baseMode ? "Search branches" : "Find or create a branch",
          autocomplete: "off",
          spellcheck: "false",
          "data-autofocus": "",
        })
        .prop("value", query())
        .on("input", ({ value }) => (set(queryState, value), undefined)),
      h.div.class("menu-list").children(
        canCreate()
          ? MenuItem(
              h,
              {
                label: `Create “${query().trim()}”`,
                hint: `from ${here}`,
                icon: "plus",
                close,
                run: plugin.action("create branch", () => checkout(query().trim(), true)),
              },
              { key: "create" },
            )
          : null,
        ...filtered().map((branch) =>
          MenuItem(
            h,
            {
              label: shortened(branch.name),
              hint: baseMode && branch.current ? "current" : branch.worktree !== undefined ? "worktree" : branch.remote ? "remote" : "",
              checked: checked(branch),
              tip:
                !baseMode && branch.worktree !== undefined
                  ? `Checked out in ${branch.worktree}`
                  : shortened(branch.name) === branch.name
                    ? undefined
                    : branch.name,
              close,
              run: () => choose(branch),
            },
            { key: `branch:${branch.name}` },
          ),
        ),
        filtered().length === 0 && !canCreate()
          ? h.div.class("picker-empty").children(listing?._tag === "Loading" ? "Listing branches…" : "No branches")
          : null,
      ),
      baseMode
        ? h.div
            .class("menu-toggle-row")
            .attr("data-tip", `Fetch the branch first and start from ${remote}'s version of it, rather than this clone's`)
            .children(
              RefreshIcon(h),
              h.span.class("menu-label").children(`Start from ${remote}`),
              h.span.class("spacer"),
              Toggle(h, { label: `Start from ${remote}`, checked: workspace.fromRemote(), onChange: workspace.setFromRemote }),
            )
        : props.git.changes > 0
          ? h.div.class("menu-note").children("Uncommitted changes move with you; git refuses a switch that would overwrite them.")
          : null,
    ],
  });
});

/**
 * Asks before removing a worktree, saying what goes (its folder, and any uncommitted changes, which then need a second
 * word) and what stays (its branch and commits, and its threads, from which it can be made again).
 */
const RemoveWorktreeDialog = view<{ deps: Deps; path: string; close: () => void }>("RemoveWorktreeDialog", (h, props, model) => {
  const { client, threads, workspace, notify, plugin } = props.deps;
  // What it knows of the worktree's changes: each check has a seq of its own, and only the latest one's answer shows.
  const checks = owned(model, "checks", () => createLoads<string, WorkspaceStatus>());
  const removingState = local(model, "removing", false);
  // Asked as the dialog opens, and again when asked to after a failure. A failure shows in the dialog.
  const ask = owned(model, "ask", () => {
    const run = () => void checks.load(props.path, () => client.channel.call(WorkspaceChannels.status, { path: props.path })).catch(() => {});
    run();
    return run;
  });
  const check = checks.of(props.path);
  const checking = check === undefined || check._tag === "Loading";
  const status = check?._tag === "Loaded" ? check.value : undefined;
  const removing = get(removingState);
  /** The worktree's own folder, which goes whole: the path asked about may be a folder in it. */
  const root = status?.git?.root ?? props.path;
  const inIt = threads
    .list()
    .filter((session) => (session.cwd === props.path || session.cwd === root || session.cwd.startsWith(`${root}/`)) && session.lastSeq > 0);
  const running = inIt.some((session) => threads.running().includes(session.id));
  const changes = status?.git?.changes ?? 0;
  const branch = status?.git?.branch ?? workspace.place(props.path)?.branch ?? folderName(props.path);
  const remove = plugin.action("remove the worktree", async () => {
    set(removingState, true);
    try {
      await client.channel.call(WorkspaceChannels.removeWorktree, { path: props.path, ...(changes > 0 ? { force: true } : {}) });
      props.close();
      notify.toast({ level: "info", message: `Removed the worktree of ${branch}` });
    } catch (error) {
      notify.report(error, "Could not remove the worktree");
    } finally {
      set(removingState, false);
      await workspace.refreshPlaces([...new Set([props.path, ...inIt.map((session) => session.cwd)])]);
      await workspace.refresh();
    }
  });
  return Dialog(h, {
    title: `Remove the worktree of ${branch}?`,
    onClose: props.close,
    class: "remove-worktree-dialog",
    footer: [
      h.button
        .class("button")
        .attr("data-autofocus", "")
        .on("click", () => (props.close(), undefined))
        .children("Cancel"),
      check?._tag === "Failed"
        ? h.button
            .class("button")
            .on("click", () => (ask(), undefined))
            .children("Check again")
        : null,
      // Unchecked, it removes without forcing: git refuses a worktree with changes then, and says so.
      h.button
        .class("button", "button-danger")
        .prop("disabled", running || removing || checking)
        .on("click", () => (remove(), undefined))
        .children(changes > 0 ? "Remove, losing the changes" : "Remove worktree"),
    ],
    children: [
      h.p(
        "Its folder, ",
        h.code(root),
        ", is deleted. The branch ",
        h.code(branch),
        ` and its commits stay${inIt.length > 0 ? `, and so do its ${threadCount(inIt.length)}, from which you can make it again` : ""}.`,
      ),
      changes > 0
        ? h.p.class("workspace-warning-text").children(`It has ${plural(changes, "uncommitted change")}, which would be lost: commit them first to keep them.`)
        : null,
      check?._tag === "Failed"
        ? h.p
            .class("workspace-warning-text")
            .children(
              `Could not ask whether it has uncommitted changes (${check.error instanceof Error ? check.error.message : String(check.error)}). Removing it then stops if it has any.`,
            )
        : null,
      running ? h.p.class("workspace-warning-text").children("A turn is running in it; stop it first.") : null,
    ],
  });
});

/**
 * Where a thread works: a new chat's project, place in it, and branch, under its prompt (`ThreadStart`); an open
 * thread's, as rows of its card (`ThreadCard`), with what can be done with its worktree (`WorktreeActions`). And the
 * worktree setting for new chats.
 */
export default defineWebPlugin({
  id: "workspace.bar",
  styles,
  requires: { client: Client, threads: Threads, workspace: Workspace, notify: Notify, slots: Slots, dialogs: Dialogs },
  setup: ({ client, threads, workspace, notify, slots, dialogs }, plugin) => {
    const deps: Deps = {
      client,
      threads,
      workspace,
      notify,
      slots,
      dialogs,
      plugin,
      branches: createLoads(),
      switching: createOps(),
      // The dialog's subject is the worktree, fixed as the person asks. It closes if the worktree goes meanwhile.
      askRemove: (path) => dialogs.open(REMOVE_DIALOG, { subject: path, holds: () => workspace.place(path)?.exists !== false }),
    };
    slots.add(ThreadStart, { id: "workspace", order: 0, component: view("WorkspaceStartItem", (h) => WorkspaceStart(h, { props: { deps } })) });
    // An open thread's: its project, where in it it works, and its branch, which the row's menu switches (git keeps a running turn's).
    const status = workspace.status;
    slots.add(ThreadCard, {
      id: "workspace.folder",
      order: 10,
      group: "workspace",
      component: view("ProjectCardRow", (h) => ProjectRow(h, { props: { deps } })),
    });
    slots.add(ThreadCard, { id: "workspace.where", order: 15, group: "workspace", component: view("WhereCardRow", (h) => WhereRow(h, { props: { deps } })) });
    slots.add(ThreadCard, {
      id: "workspace.branch",
      order: 20,
      group: "workspace",
      component: view("BranchCardRow", (h) => {
        const git = status()?.git;
        return workspace.isStandalone(workspace.workingDir() ?? "") || git === undefined
          ? null
          : BranchPicker(h, { props: { deps, git, onChanged: workspace.setStatus, variant: "row", placement: "bottom-end" } });
      }),
    });

    const exists = (path: string) => workspace.place(path)?.exists !== false;
    slots.add(WorktreeActions, {
      id: "workspace-bar.new-thread",
      order: 10,
      label: () => "New thread here",
      icon: iconView("pen-square"),
      when: exists,
      run: (path) => void threads.newThread(path),
    });
    slots.add(WorktreeActions, {
      id: "workspace-bar.copy-path",
      order: 20,
      label: () => "Copy path",
      icon: iconView("copy"),
      run: (path) => void copyAndTell(notify, path),
    });
    /** Makes a removed worktree again where it was, on its branch: a thread whose worktree was removed goes on in it. */
    const restore = (path: string): Promise<unknown> =>
      client.channel.call(WorkspaceChannels.restoreWorktree, { path }).then(
        (status) => {
          notify.toast({ level: "info", message: `Restored the worktree at ${status.git?.root ?? path}` });
          // Every thread in it, a folder in it too, works there again.
          const root = status.git?.root ?? path;
          const cwds = threads.list().flatMap((session) => (session.cwd === root || session.cwd.startsWith(`${root}/`) ? [session.cwd] : []));
          return Promise.all([workspace.refreshPlaces([...new Set([path, ...cwds])]), workspace.refresh()]);
        },
        (error: unknown) => notify.report(error, "Could not restore the worktree"),
      );
    const removed = (path: string) => !exists(path) && workspace.place(path)?.worktree === true;
    slots.add(WorktreeActions, {
      id: "workspace-bar.restore",
      order: 30,
      label: () => "Restore worktree",
      icon: iconView("history"),
      when: removed,
      run: (path) => void restore(path),
    });
    // A thread whose worktree is gone would work in a folder that is not there: say so where its next prompt is written.
    const restoreShown = plugin.action("restore the worktree", (path: string) => restore(path));
    slots.add(ComposerNotices, {
      id: "workspace-bar.removed",
      order: 40,
      component: view("WorktreeRemovedNotice", (h) => {
        const path = threads.active()?.cwd;
        if (threads.blank() || path === undefined || !removed(path)) return null;
        return h.div
          .class("callout", "callout-warn", "composer-callout")
          .attrs({
            role: "status",
            "data-tip": `Its branch, ${workspace.place(path)?.branch ?? folderName(path)}, is kept: restoring makes the worktree again on it`,
          })
          .children(
            WorktreeIcon(h),
            h.span("This thread's worktree was removed."),
            h.button
              .class("button", "small")
              .on("click", () => (restoreShown(path), undefined))
              .children("Restore"),
          );
      }),
    });
    slots.add(WorktreeActions, {
      id: "workspace-bar.remove",
      order: 90,
      section: true,
      danger: true,
      label: () => "Remove worktree…",
      icon: iconView("trash"),
      when: exists,
      run: deps.askRemove,
    });
    slots.add(Layers, {
      id: REMOVE_DIALOG,
      order: 35,
      component: view("RemoveWorktreeLayer", (h) => {
        const open = dialogOpen(dialogs.state(), REMOVE_DIALOG);
        // Each opening draws afresh, and closes only itself: a removal ending after another dialog opened leaves that one.
        return open === undefined
          ? null
          : RemoveWorktreeDialog(h, { key: `remove-${open.seq}`, props: { deps, path: open.subject as string, close: () => dialogs.close(open.seq) } });
      }),
    });

    // The row made once, so turning it leaves it drawn, with focus where it was.
    const worktreeSetting: SettingsEntry = {
      text: "Start in a new worktree git branch checkout workspace",
      view: view("NewWorktreeSetting", (h) =>
        SettingRow(h, {
          title: "Start in a new worktree",
          description: "In a git repository, a new thread gets its own checkout on a new branch, so its changes stay apart.",
          children: Toggle(h, { label: "Start in a new worktree", checked: workspace.worktree().enabled, onChange: workspace.setWorktree }),
        }),
      ),
    };
    slots.add(SettingsGroups, {
      id: "workspace-bar",
      section: SectionIds.general,
      title: "New threads",
      order: 10,
      entries: () => [worktreeSetting],
    });
  },
});
