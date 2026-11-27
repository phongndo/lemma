import type { SessionInfo, SessionMarks } from "@lemma/sessions";
import { formatKeys, withKeys } from "@lemma/web/keys";
import { sessionTitle, ThreadActions, SidebarRow } from "@lemma/threads";
import { SidebarActions, SidebarFooter } from "@lemma/frame";
import type { LayoutService } from "@lemma/frame";
import { Each, get, latest, local, onUnmount, owned, peek, ref, set, untrack, view } from "@lemma/web";
import type { ThreadAttention, ThreadsService } from "@lemma/threads";
import type { Content, LiveH, SlotsService, WebPluginContext } from "@lemma/web";
import { ArchiveIcon, Avatar, ChevronDownIcon, PinIcon, PinOffIcon, RedoIcon, SidebarIcon } from "@lemma/look";
import { plural } from "@lemma/web/format";
import { Heads, dragItems, dragTo, dropVerb, dropped, sectionIn, sections } from "./list.ts";
import type { DropVerb, Marks, NestedAgent, Section } from "./list.ts";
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

/** A thread's row, as the `sidebar.row` part draws it: it follows the thread as it changes. */
const makeThreadItem = (deps: Deps) => {
  const { threads, slots } = deps;
  const actionsFor = (session: SessionInfo) => slots.list(ThreadActions).filter((action) => action.when?.(session) ?? true);
  return view<{ readonly id: string; readonly onPick: () => void }>("SidebarThread", (h, props) => {
    const { id } = props;
    const session = deps.sessionOf(id);
    if (session === undefined) return null;
    const place = deps.place(session.cwd);
    return SidebarRow(h, {
      session,
      active: threads.activeId() === id,
      running: threads.running().includes(id),
      ...attentionProps(deps.attention(id)),
      drafted: threads.activeId() !== id && threads.drafts().has(id),
      now: deps.now(),
      href: threads.href(id),
      select: () => {
        void threads.select(id);
        props.onPick();
      },
      rename: (title) => void threads.rename(id, title),
      actions: actionsFor(session),
      project: place.project,
      branch: place.branch,
      worktree: place.worktree,
      archive: () => {
        const now = untrack(() => deps.sessionOf(id));
        if (now !== undefined) (now.archived === true ? deps.unarchive : deps.archive)(now);
      },
      pin:
        session.archived === true
          ? undefined
          : () => {
              const now = untrack(() => deps.sessionOf(id));
              if (now !== undefined) deps.pin(now, now.pinned !== true);
            },
      archivedAt: deps.archivedAt(id),
      shortcut: deps.shortcut(id),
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
const makeNestedAgents = (deps: Deps, plugin: Pick<WebPluginContext<unknown>, "action">) => {
  const { threads } = deps;
  const openAgent = plugin.action("open an agent's thread", (id: string) => threads.select(id));
  return view<{ readonly parent: string; readonly onPick: () => void }>("NestedAgents", (h, props, model) => {
    const rows = deps.agents().get(props.parent) ?? [];
    const agents = rows.map((row) => row.session);
    const chosen = local<boolean | undefined>(model, "chosen", undefined);
    if (agents.length === 0) return null;
    const working = agents.filter((agent) => threads.running().includes(agent.id) || deps.attention(agent.id)?.state === "waiting").length;
    const activeId = threads.activeId();
    const near = activeId === props.parent || agents.some((agent) => agent.id === activeId);
    const open = get(chosen) ?? (working > 0 || near);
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
                        now: deps.now(),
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

/** A drag of a thread under way: which, and the list as it was when it began. */
interface Drag {
  readonly id: string;
  readonly initial: readonly string[];
}

/** What the sidebar keeps of its own between draws: the list's elements. */
interface SidebarBag {
  nav: HTMLElement | undefined;
  area: HTMLElement | undefined;
}

/**
 * The sidebar: its head, the list of threads (drafts, then the pinned and active in the order dragged into), the archived
 * panel, and its foot. `deps` is what it reads of the threads and does to them.
 */
export const makeSidebar = (deps: Deps, plugin: WebPluginContext<unknown>) => {
  const { threads, layout, keysOf } = deps;
  const ThreadItem = makeThreadItem(deps);
  const Agents = makeNestedAgents(deps, plugin);
  return view<{ readonly onPick: () => void }>("Sidebar", (h, props, model) => {
    const current = latest(model, "props", props);
    const onPick = () => current().onPick();
    // Dragging: the list is held as dragged (`arranged`) from the drag's start to its drop's change landing, so it does
    // not move under the pointer, nor jump back while the change is on its way.
    // The archived are not among the items dragged: they are in their own panel, which as a whole is a place to drop one.
    const listed = dragItems(deps.lists().pinned, deps.lists().active, []);
    const arranged = local<readonly string[] | undefined>(model, "arranged", undefined);
    const drag = local<Drag | undefined>(model, "drag", undefined);
    /** The dragged thread is over the archived panel: dropping it archives it. */
    const toArchive = local(model, "toArchive", false);
    /**
     * The sections' names show a frame after a drag starts: the dragged row is placed under the pointer first, so the
     * rows they push down move under it rather than taking it with them.
     */
    const heads = local(model, "heads", false);
    const bag = owned<SidebarBag>(model, "bag", () => ({ nav: undefined, area: undefined }));
    /** The items as they are now, for the drag's handlers, which run between draws. */
    const itemsNow = () => peek(arranged) ?? untrack(() => dragItems(deps.lists().pinned, deps.lists().active, []));
    const handlers: SortHandlers = {
      list: () => bag.area,
      start: (id) => {
        set(toArchive, false);
        set(drag, { id, initial: itemsNow() });
        requestAnimationFrame(() => set(heads, peek(drag)?.id === id));
      },
      above: (over) => {
        const dragged = peek(drag);
        if (dragged === undefined || over === dragged.id) return undefined;
        const items = itemsNow();
        return items.indexOf(over) < items.indexOf(dragged.id);
      },
      over: (over) => {
        const dragged = peek(drag);
        if (dragged === undefined) return;
        set(toArchive, over === Heads.archived);
        if (over !== undefined && over !== Heads.archived) set(arranged, dragTo(itemsNow(), dragged.initial, dragged.id, over));
      },
      end: (canceled) => {
        const dragged = peek(drag);
        /** The items with the dragged thread among the archived (after their head, last): what dropping on the panel does. */
        const at = peek(toArchive) && dragged !== undefined ? [...itemsNow().filter((item) => item !== dragged.id), dragged.id] : peek(arranged);
        set(drag, undefined);
        set(heads, false);
        set(toArchive, false);
        const session = dragged === undefined ? undefined : untrack(() => deps.sessionOf(dragged.id));
        if (canceled || dragged === undefined || at === undefined || session === undefined) return void set(arranged, undefined);
        const drop = dropped(untrack(deps.marks), dragged.initial, at, dragged.id, session.pinned === true);
        void deps.drop(session, drop.marks, drop.change).finally(() => set(arranged, undefined));
      },
    };
    const handlersNow = latest(model, "handlers", handlers);
    // The list's drag and drop, made at its first draw, as its items attach to it before the list does.
    const sorter = owned(model, "sorter", () => createSorter(handlersNow));
    onUnmount(model, "sorter", () => sorter.destroy());

    const items = get(arranged) ?? listed;
    const dragged = get(drag);
    /** The section the dragged thread is in now, where dropping it puts it: its name takes the accent. */
    const target: Section | undefined = dragged === undefined ? undefined : get(toArchive) ? "archived" : sectionIn(items, dragged.id);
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
    const showHeads = get(heads);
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
                row: (h, id) => ThreadItem(h, { key: `row:${id}`, props: { id, onPick } }),
                heads: showHeads,
                target: get(toArchive),
                area: () => bag.area,
                sorter,
              },
            }),
          ),
        h.div.class("sidebar-foot").children(Each(h, { slot: SidebarFooter, props: { onPick } })),
      );
  });
};
