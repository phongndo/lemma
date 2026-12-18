import type { SessionInfo } from "@lemma/sessions";
import { relativeTime } from "@lemma/web/format";
import { stepFor } from "@lemma/web/keys";
import { sessionTitle, threadCount, ThreadWaits, waitingOn } from "@lemma/threads";
import type { ThreadsService } from "@lemma/threads";
import type { WorkspaceService } from "@lemma/workspace/web";
import { get, latest, local, memo, owned, ref, set, ownSignal, view } from "@lemma/web";
import type { Content, LiveH, SlotsService, WebPluginContext } from "@lemma/web";
import {
  AgentIcon,
  ArchiveIcon,
  CheckIcon,
  ConfirmDelete,
  FilterIcon,
  MenuItem,
  Popover,
  QuestionIcon,
  RedoIcon,
  SearchField,
  Spinner,
  TrashIcon,
  WorktreeIcon,
  XIcon,
} from "@lemma/look";
import { archivedOf, dayLabel, extendSelection, groupBy, selectionOf, withSelection } from "./archived.ts";

export interface Deps {
  /** This plugin's handle: the page is drawn by the settings page, so its rows take it from here. */
  readonly plugin: Pick<WebPluginContext<unknown>, "action">;
  readonly threads: ThreadsService;
  readonly workspace: WorkspaceService;
  readonly slots: SlotsService;
  readonly now: () => number;
  /** The project a thread is filed under: its folder's (`projectOf`), or `""` for a thread with no project. */
  readonly projectOf: (cwd: string) => string;
  /** What to call a project (`projectOf`'s). */
  readonly projectName: (project: string) => string;
  /** Everything the search finds a thread by: its title, project, folder, and branch. */
  readonly text: (session: SessionInfo) => string;
  /** The page's search and project, kept in its address (`?q=…&project=…`), as a browser's history keeps its search. */
  readonly query: () => string;
  readonly setQuery: (query: string) => void;
  readonly project: () => string | undefined;
  readonly setProject: (project: string | undefined) => void;
  /** The archived threads the search and project keep, the most recently used first. */
  readonly shown: () => readonly SessionInfo[];
  readonly selection: Selection;
  /** Asks before deleting these threads for good. */
  readonly askDelete: (ids: readonly string[]) => void;
}

/**
 * The threads selected, kept by the plugin while the page shows, so its keys (Escape, ⌘A) reach it wherever focus is;
 * leaving the page drops it. A plain pick sets the anchor and keeps the selection as it then is (`base`): a Shift-pick
 * sets the run from the anchor over that, so a second one grows or shrinks the run (`extendSelection`).
 */
export interface Selection {
  readonly selected: () => ReadonlySet<string>;
  readonly anchor: () => string | undefined;
  /** Sets the selection, and the anchor a Shift-pick runs from (none: a Shift-pick then starts one). */
  readonly settle: (next: ReadonlySet<string>, anchor: string | undefined) => void;
  /** With Shift: the run from the anchor to `id`, through `order`, over the selection as the anchor found it. */
  readonly extend: (order: readonly string[], id: string) => void;
  /** Takes these out, the anchor staying: threads no longer archived. */
  readonly drop: (ids: readonly string[]) => void;
  readonly clear: () => void;
}

export const createSelection = (): Selection => {
  const [selected, setSelected] = ownSignal<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = ownSignal<string | undefined>(undefined);
  let base: ReadonlySet<string> = new Set();
  const settle = (next: ReadonlySet<string>, from: string | undefined) => {
    setSelected(next);
    setAnchor(from);
    base = next;
  };
  return {
    selected,
    anchor,
    settle,
    extend: (order, id) => setSelected(extendSelection(base, order, anchor(), id)),
    drop: (ids) => {
      base = withSelection(base, ids, false);
      setSelected(withSelection(selected(), ids, false));
    },
    clear: () => settle(new Set(), undefined),
  };
};

/** How a pick was made: with Shift, it picks the run from the last one picked. */
interface Picked {
  readonly shift: boolean;
}

/** A checkbox drawn with the look's tokens: checked, unchecked, or mixed (some of what it stands for). */
const Check = (
  h: LiveH,
  props: { readonly state: boolean | "mixed"; readonly label: string; readonly nav?: string; readonly onToggle: (pick: Picked) => void },
): Content =>
  h.button
    .class("archived-check")
    .attrs({ type: "button", role: "checkbox", "aria-checked": String(props.state), "aria-label": props.label, "data-nav": props.nav })
    .on("click", ({ shift }) => (props.onToggle({ shift }), undefined))
    .children(
      h.span.class("archived-box").children(props.state === true ? CheckIcon(h) : null, props.state === "mixed" ? h.span.class("archived-dash") : null),
    );

const checkState = (selection: "all" | "some" | "none"): boolean | "mixed" => (selection === "all" ? true : selection === "some" ? "mixed" : false);

/** A row's place in a selection: whether it is selected, and picking it (with Shift, the run from the last one picked). */
interface RowSelection {
  readonly selected: boolean;
  readonly pick: (pick: Picked) => void;
}

/** A row's own actions, each run as this plugin's: made once for the row's thread. */
const rowActions = (deps: Deps, id: string) => ({
  open: deps.plugin.action("open thread", () => deps.threads.select(id)),
  unarchive: deps.plugin.action("unarchive thread", () => deps.threads.mark(id, { archived: false })),
  remove: deps.plugin.action("delete thread", () => deps.threads.remove(id)),
});

/**
 * An archived thread, on the settings' row grid: a checkbox to select it, its lead; its title, which opens it, after an
 * agent's mark (whose thread it works for, in its tooltip); under it, its project and its worktree's branch; at the
 * end, when it was last used, or a mark while a turn still runs in it, and under the pointer, Unarchive and Delete,
 * which asks in place (`ConfirmDelete`). Its project is a link that sets the page's project filter,
 * left out while the filter already names one.
 */
const ArchivedRow = view<{ readonly deps: Deps; readonly session: SessionInfo; readonly selection: RowSelection }>("ArchivedRow", (h, props, model) => {
  const { deps } = props;
  const now = latest(model, "props", props);
  const id = props.session.id;
  const actions = owned(model, "actions", () => rowActions(deps, id));
  const title = sessionTitle(props.session);
  const project = deps.projectOf(props.session.cwd);
  const running = deps.threads.running().includes(id);
  const waiting = waitingOn(deps.slots.list(ThreadWaits), id);
  const place = deps.workspace.place(props.session.cwd);
  const branch = place?.worktree === true ? (place.branch ?? undefined) : undefined;
  const started = props.session.parent?.sessionId;
  const parent = started === undefined ? undefined : deps.threads.list().find((session) => session.id === started);
  // While Delete asks, the row's actions stay shown.
  const armed = local(model, "armed", false);
  const state = waiting ?? (running ? "Working" : undefined);
  return h.div
    .class("setting-row setting-row-pick archived-row", props.selection.selected && "selected")
    .attr("data-archived-row", id)
    .onMount(
      ref<HTMLElement>((row) => {
        // Anywhere on the row but its title and buttons picks it, as its checkbox does.
        const click = (event: MouseEvent) => {
          if ((event.target as HTMLElement).closest("a, button") !== null) return;
          now().selection.pick({ shift: event.shiftKey });
          // The keyboard goes on from the row picked.
          row.querySelector<HTMLElement>("[data-nav=check]")?.focus({ preventScroll: true });
        };
        row.addEventListener("click", click);
        return () => row.removeEventListener("click", click);
      }),
    )
    .children(
      h.span
        .class("setting-lead")
        .children(Check(h, { state: props.selection.selected, label: `Select ${title}`, nav: "check", onToggle: (pick) => props.selection.pick(pick) })),
      h.div.class("setting-text").children(
        h.div.class("archived-line").children(
          parent === undefined
            ? null
            : h.span
                .class("archived-agent")
                .attr("data-tip", `Agent of ${sessionTitle(parent)}`)
                .children(AgentIcon(h)),
          h.a
            .class("archived-title tw:truncate")
            .attrs({ href: deps.threads.href(id), draggable: "false", "data-nav": "title" })
            .on("mouseenter", () => (deps.threads.preload(id), undefined))
            .onMount(
              ref<HTMLAnchorElement>((link) => {
                const click = (event: MouseEvent) => {
                  // Shift picks the run to it, as on the rest of the row; a plain click opens it here; with another
                  // modifier, the browser opens the link elsewhere.
                  if (event.shiftKey) {
                    event.preventDefault();
                    now().selection.pick({ shift: true });
                    return;
                  }
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey) return;
                  event.preventDefault();
                  actions.open();
                };
                link.addEventListener("click", click);
                return () => link.removeEventListener("click", click);
              }),
            )
            .children(title),
        ),
        h.div.class("archived-meta").children(
          deps.project() === undefined
            ? h.button
                .class("archived-project-link")
                .attr("data-tip", `Only ${deps.projectName(project)}`)
                .on("click", () => (deps.setProject(project), undefined))
                .children(deps.projectName(project))
            : null,
          branch
            ? h.span
                .class("archived-branch", place?.exists === false && "gone")
                .attr("data-tip", place?.exists === false ? "Worktree removed; unarchiving makes it again" : props.session.cwd)
                .children(WorktreeIcon(h), branch)
            : null,
        ),
      ),
      h.div.class("setting-control archived-side").children(
        state === undefined
          ? h.span
              .class("archived-time")
              .attr("data-tip", `Last used ${new Date(props.session.updatedAt).toLocaleString()}`)
              .children(relativeTime(props.session.updatedAt, deps.now()))
          : h.span
              .class("archived-time archived-state", waiting !== undefined && "waiting")
              .attrs({ "data-tip": state, "aria-label": state })
              .children(waiting === undefined ? Spinner(h) : QuestionIcon(h)),
        h.div.class("archived-actions", get(armed) && "armed").children(
          h.button
            .class("icon-button")
            .attrs({ "aria-label": `Unarchive ${title}`, "data-tip": "Unarchive" })
            .on("click", () => (actions.unarchive(), undefined))
            .children(RedoIcon(h)),
          ConfirmDelete(h, {
            label: `Delete ${title}`,
            blocked: running ? "Stop its turn to delete it" : undefined,
            onArmed: (next) => set(armed, next),
            onConfirm: actions.remove,
          }),
        ),
      ),
    );
});

/** Which project the page shows: all of them, or one, from those with archived threads. */
const ProjectFilter = (h: LiveH, props: { readonly deps: Deps; readonly projects: readonly string[] }) => {
  const { deps } = props;
  const count = (project: string) => archivedOf(deps.threads.list()).filter((session) => deps.projectOf(session.cwd) === project).length;
  const item = (h: LiveH, project: string | undefined, label: string, close: () => void, hint?: string) =>
    MenuItem(h, { label, hint, checked: deps.project() === project, close, run: () => deps.setProject(project) });
  const chosen = deps.project();
  return Popover(h, {
    label: chosen === undefined ? "Filter by project" : `Only ${deps.projectName(chosen)}`,
    trigger:
      chosen === undefined
        ? FilterIcon(h)
        : [
            FilterIcon(h),
            // No project is `""`, a project too.
            h.span.class("archived-filter-label tw:truncate").children(deps.projectName(chosen)),
          ],
    triggerClass: chosen === undefined ? "icon-button archived-filter" : "icon-button archived-filter active",
    placement: "bottom-end",
    children: (h, close) => [
      item(h, undefined, "All projects", close),
      h.div.class("menu-sep").attr("role", "separator"),
      ...props.projects.map((project) => item(h, project, deps.projectName(project), close, String(count(project)))),
    ],
  });
};

/** The page's elements its keys move focus between. */
interface PageBag {
  list: HTMLElement | undefined;
  search: HTMLInputElement | undefined;
}

/**
 * Every archived thread, as a browser's history lists what was visited: searched, narrowed to a project, grouped by
 * when each was last used, and selected to unarchive or delete together: one by one (a row or its checkbox), a run
 * with Shift (by click, or with the arrows), a group, or all shown (⌘A). The selection outlives the search, so it can
 * gather threads from several. Arrows move between rows and back up to the search, Space picks the row in focus, and
 * Escape clears the selection. With none archived yet, what archiving is and where to do it.
 */
export const makeArchivedPage = (deps: Deps) => {
  const all = memo(() => archivedOf(deps.threads.list()));
  const groups = memo(() => groupBy(deps.shown(), (session) => dayLabel(session.updatedAt, deps.now())));
  /** The ids shown, in the order they show: what a range, ⌘A, and the arrows go through. */
  const order = memo(() => groups().flatMap((group) => group.sessions.map((session) => session.id)));
  const projects = memo(() => [...new Set(all().map((session) => deps.projectOf(session.cwd)))]);
  const filtered = () => deps.query().trim() !== "" || deps.project() !== undefined;

  // The selection outlives the search, so one can be built across several; the toolbar counts those it hides.
  const { selection } = deps;
  const selected = selection.selected;
  const shownIds = memo(() => new Set(order()));
  /** The archived threads selected, shown or not: a thread unarchived or deleted meanwhile leaves the selection. */
  const chosen = memo(() => all().flatMap((session) => (selected().has(session.id) ? [session.id] : [])));
  const hidden = () => chosen().filter((id) => !shownIds().has(id)).length;
  const clear = selection.clear;
  const pick = (id: string, { shift }: Picked) => {
    if (shift && selection.anchor() !== undefined) selection.extend(order(), id);
    else selection.settle(withSelection(selected(), [id], !selected().has(id)), id);
  };
  const rowSelection = (id: string): RowSelection => ({ selected: selected().has(id), pick: (made) => pick(id, made) });
  const toggleAll = (ids: readonly string[]) => selection.settle(withSelection(selected(), ids, selectionOf(selected(), ids) !== "all"), undefined);
  // Each leaves the selection once unarchived (`notArchived`); one that fails, which `mark` reports, stays selected.
  const unarchive = deps.plugin.action("unarchive threads", () => Promise.all(chosen().map((id) => deps.threads.mark(id, { archived: false }))));

  /** A row's element to focus: its checkbox, or its title (`nav`). */
  const focusRow = (row: HTMLElement | undefined, nav: string) => {
    const focus = row?.querySelector<HTMLElement>(`[data-nav=${nav}]`) ?? row?.querySelector<HTMLElement>("[data-nav]");
    if (focus === null || focus === undefined) return false;
    focus.focus();
    focus.scrollIntoView({ block: "nearest" });
    return true;
  };
  const onKey = (bag: PageBag) => (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    const rows = () => [...(bag.list?.querySelectorAll<HTMLElement>("[data-archived-row]") ?? [])];
    const row = target.closest<HTMLElement>("[data-archived-row]");
    const rowId = row?.dataset.archivedRow;
    if (event.key === "ArrowDown" && target === bag.search) {
      // From the search down into the list, at its first row.
      if (focusRow(rows()[0], "check")) event.preventDefault();
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && row !== null && rowId !== undefined) {
      // To the next row or the previous, at its checkbox or title as here, round past the ends as every list goes
      // (`stepFor`); up from the first, back to the search, where the list starts. With Shift, the run from the anchor
      // (this row, when there is none) follows, and stops at the ends: a run does not go round.
      const all = rows();
      const at = all.indexOf(row);
      event.preventDefault();
      if (event.key === "ArrowUp" && at === 0) {
        bag.search?.focus();
        return;
      }
      const step = stepFor(event.key, at, all.length)!;
      if (event.shiftKey && step > at !== (event.key === "ArrowDown")) return;
      const next = all[step]!;
      focusRow(next, target.closest<HTMLElement>("[data-nav]")?.dataset.nav ?? "check");
      if (!event.shiftKey) return;
      if (selection.anchor() === undefined) selection.settle(withSelection(selected(), [rowId], true), rowId);
      selection.extend(order(), next.dataset.archivedRow!);
    } else if (event.key === " " && rowId !== undefined && target.closest("[data-nav=title]") !== null) {
      // Space on a title picks its row, as on its checkbox, rather than scrolling the page.
      event.preventDefault();
      pick(rowId, { shift: event.shiftKey });
    }
  };
  // Shift-clicking picks a run of rows; it should not also select their text.
  const onMouseDown = (event: MouseEvent) => {
    if (event.shiftKey && (event.target as HTMLElement).closest("[data-archived-row]") !== null) event.preventDefault();
  };
  const byId = memo(() => new Map(all().map((session) => [session.id, session])));

  return view("ArchivedPage", (h, _props, model) => {
    const bag = owned<PageBag>(model, "bag", () => ({ list: undefined, search: undefined }));
    if (all().length === 0)
      return h.div
        .key("empty")
        .class("archived-empty")
        .children(
          ArchiveIcon(h),
          h.h2("No archived threads"),
          h.p
            .class("muted")
            .children(
              "Archive a thread to put it away without deleting it: from its ",
              "⋯ menu",
              ", or from its row in the sidebar. It waits here, to open, unarchive, or delete.",
            ),
        );
    const shownGroups = groups();
    return h.div
      .key("page")
      .class("archived-page")
      .onMount(
        ref<HTMLElement>((page) => {
          const keydown = onKey(bag);
          page.addEventListener("keydown", keydown);
          page.addEventListener("mousedown", onMouseDown);
          return () => {
            page.removeEventListener("keydown", keydown);
            page.removeEventListener("mousedown", onMouseDown);
          };
        }),
      )
      .children(
        // One row: the search, always; beside it, the selection while there is one, then the project.
        h.div.class("archived-toolbar").children(
          SearchField(h, {
            value: deps.query(),
            onInput: deps.setQuery,
            placeholder: "Search archived threads",
            label: "Search archived threads",
            ref: (input) => (bag.search = input),
            children: [
              chosen().length > 0
                ? h.div
                    .key("selection")
                    .class("archived-selection")
                    .attrs({ role: "group", "aria-label": "Selection" })
                    .children(
                      Check(h, {
                        state: checkState(selectionOf(selected(), order())),
                        label: selectionOf(selected(), order()) === "all" ? "Select none shown" : "Select all shown",
                        onToggle: () => toggleAll(order()),
                      }),
                      h.span.class("archived-chosen").children(`${chosen().length} selected`),
                      hidden() > 0
                        ? h.span.class("archived-hidden").attr("data-tip", "Selected, though the search hides them").children(`${hidden()} hidden`)
                        : null,
                      h.button
                        .class("icon-button")
                        .attrs({ "aria-label": "Unarchive selected", "data-tip": "Unarchive" })
                        .on("click", () => (unarchive(), undefined))
                        .children(RedoIcon(h)),
                      h.button
                        .class("icon-button archived-bar-delete")
                        .attrs({ "aria-label": "Delete selected", "data-tip": "Delete" })
                        .on("click", () => (deps.askDelete(chosen()), undefined))
                        .children(TrashIcon(h)),
                      h.button
                        .class("icon-button")
                        .attrs({ "aria-label": "Clear selection", "data-tip": "Clear · Esc" })
                        .on("click", () => (clear(), undefined))
                        .children(XIcon(h)),
                    )
                : h.span
                    .key("count")
                    .class("archived-count")
                    .children(filtered() ? `${order().length} of ${all().length}` : threadCount(all().length)),
              ProjectFilter(h, { deps, projects: projects() }),
            ],
          }),
        ),
        h.div
          .class("archived-list", chosen().length > 0 && "selecting")
          .onMount(
            ref<HTMLElement>((list) => {
              bag.list = list;
              return () => {
                bag.list = undefined;
              };
            }),
          )
          .children(
            shownGroups.length === 0
              ? h.div
                  .key("none")
                  .class("archived-none")
                  .children(
                    h.p.class("settings-empty").children(`No archived threads match${deps.query().trim() === "" ? " here" : ` “${deps.query().trim()}”`}`),
                    h.button
                      .class("button small")
                      .on("click", () => {
                        deps.setQuery("");
                        deps.setProject(undefined);
                        return undefined;
                      })
                      .children("Show all"),
                  )
              : shownGroups.map((group) => {
                  const ids = group.sessions.map((session) => session.id);
                  return h.section
                    .key(`group:${group.key}`)
                    .class("archived-group")
                    .children(
                      h.h3
                        .class("archived-group-title")
                        .children(
                          h.span
                            .class("setting-lead")
                            .children(
                              Check(h, { state: checkState(selectionOf(selected(), ids)), label: `Select ${group.key}`, onToggle: () => toggleAll(ids) }),
                            ),
                          h.span(group.key),
                        ),
                      // Keyed by id, so a row holds still (and Delete stays armed) as its thread changes.
                      h.div.class("archived-rows").children(
                        ids.map((id) => {
                          const session = byId().get(id);
                          return session === undefined ? null : ArchivedRow(h, { key: id, props: { deps, session, selection: rowSelection(id) } });
                        }),
                      ),
                    );
                }),
          ),
      );
  });
};
