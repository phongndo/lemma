import type { SessionInfo, SessionMarks } from "@lemma/sessions";
import { formatKeys, withKeys } from "@lemma/web/keys";
import { sessionTitle, ThreadActions, SidebarRow } from "@lemma/threads";
import { SidebarActions, SidebarFooter, menuActions } from "@lemma/frame";
import type { LayoutService } from "@lemma/frame";
import { Each, get, latest, local, memo, onUnmount, owned, peek, ref, set, untrack, view } from "@lemma/web";
import type { ThreadAttention, ThreadsService } from "@lemma/threads";
import type { Accessor, Content, LiveH, SlotsService, WebPluginContext } from "@lemma/web";
import { ArchiveIcon, Avatar, ChevronDownIcon, PinIcon, PinOffIcon, RedoIcon, SidebarIcon } from "@lemma/look";
import { plural } from "@lemma/web/format";
import {
  Heads,
  dragEnded,
  dragItems,
  dragStarted,
  draggedOver,
  dropSettled,
  dropVerb,
  dropped,
  headsShown,
  noDrag,
  sectionIn,
  sections,
  shownItems,
} from "./list.ts";
import type { DragState, DropVerb, Marks, NestedAgent, Section } from "./list.ts";
import { ArchivedPanel } from "./archived.ts";
import { keepFocus, rowKeys } from "./focus.ts";
import { DraftRow, Status, attentionProps } from "./row.ts";
import { createSorter } from "./sortable.ts";
import type { SortHandlers } from "./sortable.ts";

export interface Deps {
  readonly threads: ThreadsService;
  readonly slots: SlotsService;
  readonly layout: LayoutService;
  readonly now: () => number;
  readonly lists: () => ReturnType<typeof sections>;
  /** Each thread by id, as it is now, so its row follows it. */
  readonly sessionOf: (id: string) => SessionInfo | undefined;
  /** Each thread's agents, and theirs, listed under it (`nestedAgents`). */
  readonly agents: () => ReadonlyMap<string, readonly NestedAgent[]>;
  /** What each thread asks of the person (`Threads.attention`). */
  readonly attention: (id: string) => ThreadAttention | undefined;
  /** What the folder `cwd` has checked out, once asked. */
  readonly place: (cwd: string) => { readonly branch?: string | undefined; readonly project: string; readonly worktree: boolean };
  readonly archive: (session: SessionInfo) => void;
  readonly unarchive: (session: SessionInfo) => void;
  readonly pin: (session: SessionInfo, pinned: boolean) => void;
  readonly archivedAt: (id: string) => number | undefined;
  /** The new threads left mid-prompt, shown above the rest. */
  readonly drafts: () => readonly SessionInfo[];
  /** A drop's new order, and the change to the thread dropped (`dropped`). */
  readonly drop: (session: SessionInfo, marks: Marks, change: SessionMarks | undefined) => Promise<void>;
  readonly marks: () => Marks;
  /** The keys that go to a thread, while all but their last are held down (`Action.onHold`). */
  readonly shortcut: (id: string) => string | undefined;
  /** The key the action `id` runs on, for a button's tip (`shownKeysOf`). */
  readonly keysOf: (id: string) => string | undefined;
}

/** Two of a thread's attention say the same. */
const sameAttention = (a: ThreadAttention | undefined, b: ThreadAttention | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.state === b.state && a.label === b.label && a.since === b.since);
/** Two lists hold the same items, in the same order. */
const sameItems = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((item, index) => item === b[index]);
type Place = ReturnType<Deps["place"]>;
const samePlace = (a: Place | undefined, b: Place | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.project === b.project && a.branch === b.branch && a.worktree === b.worktree);
const sameAgents = (a: readonly NestedAgent[], b: readonly NestedAgent[]) =>
  a.length === b.length && a.every((row, index) => row.session === b[index]!.session && row.level === b[index]!.level);
const NO_AGENTS: readonly NestedAgent[] = [];
/** Its time ticks by the second while a running turn's time shows (`ThreadAttention` working), else by the minute, for an age. */
const showsTime = (running: boolean, attention: ThreadAttention | undefined) => running && attention?.state === "working";

/**
 * A thread's row, as the `sidebar.row` part draws it: it follows the thread as it changes. Each row reads what is its
 * own through memos of its own, kept until they change for its thread, so an event appended to another thread (a new
 * list) draws nothing here. Its handlers are made once, so the part draws again only for what it shows.
 */
const makeThreadItem = (deps: Deps, minute: Accessor<number>) => {
  const { threads, slots } = deps;
  /** What the row of thread `id` reads, made as the row's own; `onPick` is its latest. */
  const rowOf = (id: string, onPick: () => void) => {
    const session = memo(() => deps.sessionOf(id));
    const attention = memo(() => deps.attention(id), { equals: sameAttention });
    const running = memo(() => threads.running().includes(id));
    const active = memo(() => threads.activeId() === id);
    const drafted = memo(() => !active() && threads.drafts().has(id));
    const place = memo(
      () => {
        const now = session();
        return now === undefined ? undefined : deps.place(now.cwd);
      },
      { equals: samePlace },
    );
    // Another plugin's `when` that throws is its fault: its item leaves, and the row draws with the rest (`menuActions`).
    const actions = memo(
      () => {
        const now = session();
        return now === undefined ? [] : menuActions(slots, ThreadActions, now);
      },
      { equals: sameItems },
    );
    const archivedAt = memo(() => deps.archivedAt(id));
    const shortcut = memo(() => deps.shortcut(id));
    const sessionNow = () => untrack(session);
    return {
      session,
      attention,
      running,
      active,
      drafted,
      place,
      actions,
      archivedAt,
      shortcut,
      now: () => (showsTime(running(), attention()) ? deps.now() : minute()),
      select: () => {
        void threads.select(id);
        onPick();
      },
      rename: (title: string) => void threads.rename(id, title),
      archive: () => {
        const now = sessionNow();
        if (now !== undefined) (now.archived === true ? deps.unarchive : deps.archive)(now);
      },
      pin: () => {
        const now = sessionNow();
        if (now !== undefined) deps.pin(now, now.pinned !== true);
      },
    };
  };
  return view<{ readonly id: string; readonly onPick: () => void }>("SidebarThread", (h, props, model) => {
    const current = latest(model, "props", props);
    // Its id is fixed: the list keys each row by it.
    const row = owned(model, "row", () => rowOf(props.id, () => current().onPick()));
    const session = row.session();
    if (session === undefined) return null;
    const place = row.place()!;
    return SidebarRow(h, {
      session,
      active: row.active(),
      running: row.running(),
      ...attentionProps(row.attention()),
      drafted: row.drafted(),
      now: row.now(),
      href: threads.href(props.id),
      select: row.select,
      rename: row.rename,
      actions: row.actions(),
      project: place.project,
      branch: place.branch,
      worktree: place.worktree,
      archive: row.archive,
      pin: session.archived === true ? undefined : row.pin,
      archivedAt: row.archivedAt(),
      shortcut: row.shortcut(),
    });
  });
};

/** The words a dragged thread shows for what dropping it where it is would do. */
const verbs: Readonly<Record<DropVerb, (h: LiveH) => Content>> = {
  pin: (h) => [PinIcon(h), "Pin"],
  unpin: (h) => [PinOffIcon(h), "Unpin"],
  archive: (h) => [ArchiveIcon(h), "Archive"],
  unarchive: (h) => [RedoIcon(h), "Unarchive"],
};

/**
 * The agents a thread started, under its card (`nestedAgents`): a line of how many, open while one works or waits on the
 * person, or it or one of them is shown, unless the person folded it; each a slim row of its picture, its title (its
 * name), and its state, which opens the agent's thread.
 */
const makeNestedAgents = (deps: Deps, plugin: Pick<WebPluginContext<unknown>, "action">, minute: Accessor<number>) => {
  const { threads } = deps;
  const openAgent = plugin.action("open an agent's thread", (id: string) => threads.select(id));
  return view<{ readonly parent: string; readonly onPick: () => void }>("NestedAgents", (h, props, model) => {
    // Its own thread's agents, kept until they change: most threads have none, and a new list draws nothing for them.
    const rows = owned(model, "rows", () => memo(() => deps.agents().get(props.parent) ?? NO_AGENTS, { equals: sameAgents }))();
    const agents = rows.map((row) => row.session);
    const chosen = local<boolean | undefined>(model, "chosen", undefined);
    if (agents.length === 0) return null;
    const working = agents.filter((agent) => threads.running().includes(agent.id) || deps.attention(agent.id)?.state === "waiting").length;
    const activeId = threads.activeId();
    const near = activeId === props.parent || agents.some((agent) => agent.id === activeId);
    const open = get(chosen) ?? (working > 0 || near);
    // By the second only while an agent shown has a running turn's time to show.
    const now = open && agents.some((agent) => showsTime(threads.running().includes(agent.id), deps.attention(agent.id))) ? deps.now() : minute();
    return h.div.class("thread-agents").children(
      h.button
        .class("thread-agents-toggle")
        .attrs({ type: "button", "aria-expanded": String(open) })
        .on("click", () => (set(chosen, !open), undefined))
        .children(
          h.span.class("thread-agents-chevron").attr("aria-hidden", "true").children(ChevronDownIcon(h)),
          h.span(plural(agents.length, "agent")),
          working > 0 ? h.span.class("thread-agents-working").children(`· ${working} working`) : null,
        ),
      open
        ? h.ul.class("thread-agents-rows").children(
            rows.map(({ session: agent, level }) =>
              h.li
                .key(agent.id)
                .style({ "--agent-level": String(level - 1) })
                .children(
                  h.button
                    .class("thread-agent", activeId === agent.id && "active")
                    .attrs({
                      type: "button",
                      "aria-current": activeId === agent.id ? "page" : undefined,
                      "data-session-row": "",
                      "data-tip": sessionTitle(agent),
                    })
                    .on("mouseenter", () => (threads.preload(agent.id), undefined))
                    .on("click", () => {
                      openAgent(agent.id);
                      props.onPick();
                      return undefined;
                    })
                    .children(
                      Avatar(h, { seed: agent.id, size: 16 }),
                      h.span.class("thread-agent-title").children(sessionTitle(agent)),
                      Status(h, {
                        session: agent,
                        running: threads.running().includes(agent.id),
                        ...attentionProps(deps.attention(agent.id)),
                        now,
                      }),
                    ),
                ),
            ),
          )
        : null,
    );
  });
};

/** A button in the sidebar's head, its tip naming its keys: it runs, then `onPick` closes the drawer on narrow screens. */
export const HeadButton = (
  h: LiveH,
  props: { readonly label: string; readonly keys: string | undefined; readonly run: () => void; readonly onPick: () => void; readonly newThread?: boolean },
  icon: Content,
): Content =>
  h.button
    .class("icon-button")
    .attrs({ "aria-label": props.label, "data-new-thread": props.newThread ? "" : undefined, "data-tip": withKeys(props.label, props.keys) })
    .on("click", () => {
      props.run();
      props.onPick();
      return undefined;
    })
    .children(icon);

/** What the sidebar keeps of its own between draws: the list's elements, and how many drops it has made. */
interface SidebarBag {
  nav: HTMLElement | undefined;
  area: HTMLElement | undefined;
  /** Numbers each drop, so only the latest one's landing lets the list go. */
  drops: number;
}

/**
 * The sidebar: its head, the list of threads (drafts, then the pinned and active in the order dragged into), the archived
 * panel, and its foot. `deps` is what it reads of the threads and does to them.
 */
export const makeSidebar = (deps: Deps, plugin: WebPluginContext<unknown>) => {
  const { threads, layout, keysOf } = deps;
  /** The time by the minute, for ages: it changes as a minute passes, not as the clock ticks each second while a turn runs. */
  const minute = memo(deps.now, { equals: (a, b) => Math.floor(a / 60_000) === Math.floor(b / 60_000) });
  const ThreadItem = makeThreadItem(deps, minute);
  const Agents = makeNestedAgents(deps, plugin, minute);
  return view<{ readonly onPick: () => void }>("Sidebar", (h, props, model) => {
    const current = latest(model, "props", props);
    // Made once, so each row's props stay the same between the list's draws, and the rows do not draw again.
    const onPick = owned(model, "onPick", () => () => current().onPick());
    const archivedRow = owned(model, "archivedRow", () => (h: LiveH, id: string) => ThreadItem(h, { key: `row:${id}`, props: { id, onPick } }));
    // Dragging: the list is held as dragged from the drag's start to its drop's change landing (`DragState`), so it does
    // not move under the pointer, nor jump back while the change is on its way.
    // The archived are not among the items dragged: they are in their own panel, which as a whole is a place to drop one.
    const listed = dragItems(deps.lists().pinned, deps.lists().active, []);
    const dragState = local<DragState>(model, "drag", noDrag);
    const bag = owned<SidebarBag>(model, "bag", () => ({ nav: undefined, area: undefined, drops: 0 }));
    const area = owned(model, "area", () => () => bag.area);
    /** The items as listed now, for the drag's handlers, which run between draws. */
    const listedNow = () => untrack(() => dragItems(deps.lists().pinned, deps.lists().active, []));
    const handlers: SortHandlers = {
      list: () => bag.area,
      start: (id) => {
        set(dragState, (drag) => dragStarted(drag, id, listedNow()));
        // The sections' names show a frame later: the dragged row is placed under the pointer first, so the rows they
        // push down move under it rather than taking it with them.
        requestAnimationFrame(() => set(dragState, (drag) => headsShown(drag, id)));
      },
      above: (over) => {
        const drag = peek(dragState);
        if (drag._tag !== "Dragging" || over === drag.id) return undefined;
        const items = shownItems(drag, listedNow());
        return items.indexOf(over) < items.indexOf(drag.id);
      },
      over: (over) => set(dragState, (drag) => draggedOver(drag, over, listedNow())),
      end: (canceled) => {
        const seq = ++bag.drops;
        const { state: next, drop } = dragEnded(peek(dragState), canceled, listedNow(), seq);
        const session = drop === undefined ? undefined : untrack(() => deps.sessionOf(drop.id));
        if (drop === undefined || session === undefined) return void set(dragState, noDrag);
        set(dragState, next);
        const change = dropped(untrack(deps.marks), drop.initial, drop.at, drop.id, session.pinned === true);
        void deps.drop(session, change.marks, change.change).finally(() => set(dragState, (drag) => dropSettled(drag, seq)));
      },
    };
    const handlersNow = latest(model, "handlers", handlers);
    // The list's drag and drop, made at its first draw, as its items attach to it before the list does.
    const sorter = owned(model, "sorter", () => createSorter(handlersNow));
    onUnmount(model, "sorter", () => sorter.destroy());

    const drag = get(dragState);
    const items = shownItems(drag, listed);
    const dragged = drag._tag === "Dragging" ? drag : undefined;
    /** The section the dragged thread is in now, where dropping it puts it: its name takes the accent. */
    const target: Section | undefined = dragged === undefined ? undefined : dragged.toArchive ? "archived" : sectionIn(items, dragged.id);
    /** What dropping the dragged thread where it is now would do. */
    const verb = dragged === undefined ? undefined : dropVerb(sectionIn(dragged.initial, dragged.id), target);
    /** Nothing above the archived: no draft, pinned, or active thread (as on a first run). */
    const empty = deps.drafts().length === 0 && deps.lists().pinned.length === 0 && deps.lists().active.length === 0;
    /** Each item's section, where it is now (`data-section` on its row). */
    const sectionsOf = new Map<string, Section>();
    let section: Section = "pinned";
    for (const id of items) {
      if (id === Heads.active) section = "active";
      else if (id === Heads.archived) section = "archived";
      sectionsOf.set(id, section);
    }
    const showHeads = dragged?.heads === true;
    const newChatKeys = keysOf("thread.new-chat");

    return h.nav
      .class("sidebar")
      .attr("aria-label", "Threads")
      .onMount(
        ref<HTMLElement>((nav) => {
          bag.nav = nav;
        }),
      )
      .children(
        h.div.class("sidebar-head").children(
          h.button
            .class("icon-button")
            .attrs({ "aria-label": "Toggle sidebar", "data-sidebar-toggle": "", "data-tip": withKeys("Toggle sidebar", keysOf("shell.toggle-sidebar")) })
            .on("click", () => (layout.toggleSidebar(), undefined))
            .children(SidebarIcon(h)),
          h.span.class("spacer"),
          h.div.class("sidebar-actions").children(Each(h, { slot: SidebarActions, props: { onPick } })),
        ),
        h.div
          .class("thread-list", dragged !== undefined && "dragging")
          .onMount(
            ref<HTMLDivElement>((area) => {
              bag.area = area;
              const focus = keepFocus(plugin, area, () => bag.nav?.querySelector<HTMLElement>("[data-new-thread]") ?? undefined);
              const focusOut = (event: FocusEvent) => focus.focusOut(event);
              area.addEventListener("keydown", rowKeys);
              area.addEventListener("focusin", focus.focusIn);
              area.addEventListener("focusout", focusOut);
              return () => {
                area.removeEventListener("keydown", rowKeys);
                area.removeEventListener("focusin", focus.focusIn);
                area.removeEventListener("focusout", focusOut);
                focus.dispose();
                bag.area = undefined;
              };
            }),
          )
          .children(
            h.div.class("thread-main").children(
              deps.drafts().length > 0
                ? [
                    h.ul
                      .key("drafts")
                      .class("thread-section drafts")
                      .attr("aria-label", "Unsent prompts")
                      .children(
                        deps.drafts().map((session) =>
                          h.li.key(session.id).children(
                            DraftRow(h, {
                              key: session.id,
                              props: {
                                session,
                                draft: threads.drafts().get(session.id),
                                project: deps.place(session.cwd).project,
                                active: threads.activeId() === session.id,
                                href: threads.href(session.id),
                                select: () => {
                                  void threads.select(session.id);
                                  onPick();
                                },
                                discard: () => {
                                  threads.setDraft(session.id, undefined);
                                  void threads.remove(session.id);
                                },
                              },
                            }),
                          ),
                        ),
                      ),
                    h.div.key("drafts-rule").class("drafts-rule").attr("aria-hidden", "true"),
                  ]
                : null,
              empty
                ? h.p
                    .key("empty")
                    .class("thread-empty")
                    .children(
                      deps.lists().archived.length > 0 ? "No active threads" : "No threads yet",
                      newChatKeys === undefined ? null : h.span(h.kbd(formatKeys(newChatKeys)), " starts one"),
                    )
                : null,
              h.ul
                .key("sorted")
                .class("thread-section sorted")
                .onMount(ref(sorter.list))
                .children(
                  items
                    .filter((id) => id !== Heads.archived)
                    .map((id) => {
                      if (id === Heads.pinned || id === Heads.active)
                        return h.li
                          .key(id)
                          .class(`thread-head ${id.slice("head:".length)}`)
                          .attr("data-section", sectionsOf.get(id))
                          .onMount(ref(sorter.item(id, true)))
                          .children(
                            showHeads
                              ? h.span.class("thread-head-label", target === sectionsOf.get(id) && "target").children(id === Heads.pinned ? "Pinned" : "Active")
                              : null,
                          );
                      if (deps.sessionOf(id) === undefined) return null;
                      return h.li
                        .key(id)
                        .class(dragged?.id === id && "drag-source")
                        .attr("data-section", sectionsOf.get(id))
                        .onMount(ref(sorter.item(id, false)))
                        .children(
                          ThreadItem(h, { key: `row:${id}`, props: { id, onPick } }),
                          Agents(h, { key: `agents:${id}`, props: { parent: id, onPick } }),
                          dragged?.id === id && verb !== undefined ? h.span.class("drop-verb").children(verbs[verb](h)) : null,
                        );
                    }),
                ),
            ),
            ArchivedPanel(h, {
              props: {
                archived: deps.lists().archived,
                activeId: threads.activeId(),
                row: archivedRow,
                heads: showHeads,
                target: dragged?.toArchive === true,
                area,
                sorter,
              },
            }),
          ),
        h.div.class("sidebar-foot").children(Each(h, { slot: SidebarFooter, props: { onPick } })),
      );
  });
};
