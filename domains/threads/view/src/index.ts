import { isRoute } from "@lemma/router";
import { tildePath } from "@lemma/web/format";
import { load, save } from "@lemma/web/storage";
import { dragEdge } from "@lemma/web/drag";
import { withKeys } from "@lemma/web/keys";
import {
  sessionTitle,
  ComposerRegion,
  DeleteThreadsDialog,
  ComposerTakeovers,
  Pane,
  ThreadActions,
  ThreadHeader,
  Threads,
  ThreadsActionIds,
  ThreadCard,
  ThreadStart,
  Views,
} from "@lemma/threads";
import { Actions, shownKeysOf } from "@lemma/actions";
import { Dialogs, inDesktop, Layers, Layout } from "@lemma/frame";
import { NewThreadRoute, ThreadRoute } from "@lemma/sessions";
import {
  Client,
  Contained,
  defineWebPlugin,
  Each,
  effect,
  First,
  get,
  latest,
  local,
  memo,
  Notify,
  onCleanup,
  owned,
  Pages,
  peek,
  ref,
  Router,
  set,
  signal,
  Slots,
  untrack,
  view,
  watch,
  WebPlugins,
} from "@lemma/web";
import { Workspace } from "@lemma/workspace/web";
import type { Action } from "@lemma/actions";
import type { SlotComponent, SlotItem } from "@lemma/web";
import type { ThreadAction } from "@lemma/threads";
import { CONFIRM_DELETE, iconView, LogIcon, SidebarIcon, Spinner } from "@lemma/look";
import { copyAndTell } from "@lemma/web/clipboard";
import { makeCostRow } from "./card.ts";
import { createInspector } from "./inspector.ts";
import { CLOSED, IDLE, SHOWING, cardAfter, cardOpenOn, edgeAfter, titleAfter } from "./page.ts";
import type { Card, CardEvent, Edge, EdgeEvent, Title, TitleEvent } from "./page.ts";
import { mostOf, shareOf } from "./pane.ts";
import styles from "./thread-view.css?inline";

/** The inspection pane's share of the page, once its edge is dragged; before, its width is its stylesheet's. */
const SHARE_KEY = "lemma.threads.view.pane-share";

/**
 * The page for one thread (and for a new one): its header, its first view
 * (the chat), with the composer under it when it wants one, and beside it the
 * thread's inspection pane (`inspector.ts`), whose tabs are the thread's other
 * views (the trace, a browser, any other plugin's), as many of each as are
 * wanted: it provides `Pane`. Views are siblings over the same log. An address
 * naming a view (`/threads/<id>/trajectory`) opens it in the thread's pane. The
 * pane opens from the keyboard (⌘I; ⌘T for a new tab), the header, and the
 * palette, and is resized by its edge, to a share of the page.
 */
/** The palette's Delete thread dialog, as `Dialogs` names it. */
const DELETE_DIALOG = "thread.delete";

export default defineWebPlugin({
  id: "threads.view",
  styles,
  routes: [NewThreadRoute, ThreadRoute],
  requires: {
    client: Client,
    threads: Threads,
    workspace: Workspace,
    slots: Slots,
    layout: Layout,
    notify: Notify,
    router: Router,
    webPlugins: WebPlugins,
    dialogs: Dialogs,
  },
  provides: { pane: Pane },
  setup: ({ client, threads, workspace, slots, layout, notify, router, webPlugins, dialogs }, plugin) => {
    const views = () => slots.list(Views);
    /** The view filling the page: the first. */
    const main = () => views()[0];
    const keysOf = (id: string) => shownKeysOf(slots, webPlugins.list(), id);
    /**
     * The thread card (`ThreadCard`), over an open thread's chat: closed at first, so it covers none of it until asked,
     * and open over the thread it was asked on only (`Card`): another thread shown closes it.
     */
    const [card, setCard] = signal<Card>(CLOSED);
    const moveCard = (event: CardEvent) => setCard(cardAfter(untrack(card), event));
    watch(threads.activeId, (sessionId) => moveCard({ _tag: "ThreadShown", sessionId }), { defer: true });
    const toggleCard = () => moveCard({ _tag: "Toggled", sessionId: untrack(threads.activeId) });
    const cardOpen = () => cardOpenOn(card(), threads.activeId());
    const inspector = createInspector({
      threads,
      slots,
      router,
      keysOf,
      focusChat: () => slots.get(Actions, ThreadsActionIds.focusComposer)?.run(),
      // A menu of views opens over where the card is: one at a time.
      menuOpened: () => moveCard({ _tag: "MenuOpened" }),
    });
    /** An open thread with something sent: what the card is of (a new one has its start line instead). */
    const started = () => threads.activeId() !== undefined && !threads.blank();
    /** Thread pages drawn: the pane's keys work only where it is, not over Settings, say. */
    const [drawn, setDrawn] = signal(0);
    /** The pane can open here: a thread's page is drawn, with views for its tabs. */
    /**
     * The address names a thread's page. A page draws a task after the address changes, so this, not `drawn` alone,
     * says at once that the page has left (⌘, then ⌘I: the pane's keys are gone with the thread).
     */
    const atThread = () => router.matchOf(ThreadRoute) !== undefined || router.matchOf(NewThreadRoute) !== undefined;
    const paneShown = () => drawn() > 0 && atThread() && threads.active() !== undefined && inspector.views().length > 0;
    /** The address names a thread the host does not have. */
    const unknown = () => {
      const named = router.matchOf(ThreadRoute)?.params.id;
      return named !== undefined && threads.loaded() && threads.activeId() === undefined ? named : undefined;
    };

    const add = (...actions: SlotItem<Action>[]) => {
      for (const action of actions) slots.add(Actions, action);
    };
    add(
      {
        id: "thread.new-chat",
        order: 1,
        title: "New thread",
        category: "Thread",
        icon: iconView("pen-square"),
        // ⌘N, as Codex and T3 Code have it, in the desktop app (`inDesktop`); in a browser it stays the browser's (a new
        // window), and ⌘⇧O is the app's.
        keys: inDesktop ? ["mod+n", "mod+shift+o"] : "mod+shift+o",
        global: true,
        inPages: true,
        run: () => {
          void threads.newThread();
          layout.closeDrawer();
        },
      },
      {
        id: "thread.cancel",
        order: 11,
        title: "Stop the running turn",
        category: "Thread",
        keywords: ["cancel"],
        icon: iconView("stop"),
        keys: "escape",
        when: threads.busy,
        run: threads.cancel,
      },
      {
        id: "thread.rename",
        order: 13,
        title: "Rename thread…",
        category: "Thread",
        keywords: ["title", "session"],
        keys: "mod+alt+r",
        icon: iconView("pen-square"),
        when: () => threads.active() !== undefined,
        input: () => ({ title: `Rename “${sessionTitle(threads.active())}”`, placeholder: sessionTitle(threads.active()) }),
        run: (value) => {
          const session = threads.active();
          if (session !== undefined && value !== undefined) void threads.rename(session.id, value);
        },
      },
      {
        id: "thread.copy-id",
        order: 14,
        title: "Copy thread ID",
        category: "Thread",
        keywords: ["cli", "lemma"],
        icon: iconView("copy"),
        when: () => threads.active() !== undefined,
        run: () => {
          const id = threads.activeId();
          if (id === undefined) return;
          void copyAndTell(notify, id);
        },
      },
      {
        id: "thread.pin",
        order: 15,
        title: "Pin or unpin thread",
        category: "Thread",
        icon: iconView("pin"),
        keys: "mod+alt+p",
        when: () => threads.active() !== undefined,
        run: () => {
          const session = threads.active();
          if (session !== undefined) void threads.mark(session.id, { pinned: session.pinned !== true });
        },
      },
      {
        // With no row to ask on in place, it asks in a dialog.
        id: "thread.delete",
        order: 17,
        title: "Delete thread…",
        category: "Thread",
        icon: iconView("trash"),
        when: () => threads.active() !== undefined,
        run: () => {
          setDeleting(threads.activeId());
          dialogs.open(DELETE_DIALOG);
        },
      },
    );
    /** The thread the palette's Delete thread asks about, in a dialog of the app's (`Dialogs`): one at a time, and keys held back while it shows. */
    const [deleting, setDeleting] = signal<string>();
    const asked = () => (dialogs.current() === DELETE_DIALOG ? threads.list().find((session) => session.id === deleting()) : undefined);
    slots.add(Layers, {
      id: "thread.delete",
      order: 35,
      component: view("DeleteThreadDialog", (h) => {
        const session = asked();
        return session === undefined ? null : DeleteThreadsDialog(h, { props: { plugin, threads, sessions: [session], close: () => dialogs.open(undefined) } });
      }),
    });

    // A thread's menu: its header's ⋯, and a right-click on its row.
    const menuItem = (id: string, order: number, action: ThreadAction) => slots.add(ThreadActions, { id, order, ...action });
    menuItem("thread.menu.rename", 10, { label: () => "Rename", icon: iconView("pencil"), run: (_, row) => row.rename() });
    menuItem("thread.menu.pin", 20, {
      label: (session) => (session.pinned === true ? "Unpin" : "Pin"),
      icon: iconView("pin"),
      run: (session) => void threads.mark(session.id, { pinned: session.pinned !== true }),
    });
    menuItem("thread.menu.archive", 30, {
      label: (session) => (session.archived === true ? "Unarchive" : "Archive"),
      icon: iconView("archive"),
      run: (session) => void threads.mark(session.id, { archived: session.archived !== true }),
    });
    menuItem("thread.menu.delete", 40, {
      label: () => "Delete",
      icon: iconView("trash"),
      danger: true,
      section: true,
      confirm: () => CONFIRM_DELETE,
      run: (session) => void threads.remove(session.id),
    });
    // The inspection pane opens and closes from the keyboard and the header's button, at the tab it last showed; with
    // none, they offer the views.
    add(
      {
        id: "thread.card",
        order: 12,
        title: "Toggle thread details",
        detail: "The open thread's mode, where it works, its context, and its cost, over its chat",
        category: "View",
        icon: iconView("log"),
        when: started,
        run: toggleCard,
      },
      {
        id: "thread.inspect",
        order: 12,
        title: "Toggle inspection pane",
        detail: "The trace, a browser, or any other view, beside the chat",
        category: "View",
        keys: "mod+i",
        whileTyping: true,
        when: paneShown,
        run: () => inspector.toggle(),
      },
      {
        // ⌘T, as a browser opens a tab: the pane's menu of views, a letter picking one (B, the browser). In the desktop
        // app only (`inDesktop`), as ⌘W.
        id: "thread.inspect-new-tab",
        order: 12,
        title: "New tab in the inspection pane…",
        detail: "A view to open beside the chat: the trace, a browser, a page",
        category: "View",
        ...(inDesktop ? { keys: "mod+t" } : {}),
        whileTyping: true,
        inPages: true,
        when: paneShown,
        run: () => inspector.offer(),
      },
      {
        id: "thread.inspect-maximize",
        order: 12,
        title: "Maximize or restore inspection pane",
        category: "View",
        when: () => drawn() > 0 && atThread() && inspector.open(),
        run: () => inspector.maximize(),
      },
      {
        // Ahead of closing the thread: with focus in the pane, ⌘W closes its tab, as a browser's closes the page's.
        id: "thread.inspect-close-tab",
        order: 12,
        title: "Close the inspection pane's tab",
        category: "View",
        ...(inDesktop ? { keys: "mod+w" } : {}),
        whileTyping: true,
        inPages: true,
        when: inspector.focused,
        run: () => inspector.closeShown(),
      },
    );
    // One action per view it can show, as views come and go.
    effect(() => {
      for (const item of inspector.views()) {
        onCleanup(
          slots.add(Actions, {
            id: `thread.view.${item.id}`,
            order: 12,
            title: `Show ${item.title.toLowerCase()}`,
            category: "View",
            icon: item.icon,
            when: () => threads.active() !== undefined && inspector.shownView() !== item.id,
            run: () => inspector.showView(item.id),
          }),
        );
      }
    });

    const header = (id: string, order: number, side: "start" | "end", component: SlotComponent) => slots.add(ThreadHeader, { id, order, side, component });
    // While the sidebar shows, its own head has the toggle, with the same tooltip: the shell's action, and its keys.
    header(
      "thread.sidebar-toggle",
      0,
      "start",
      view("SidebarToggle", (h) =>
        layout.sidebarHidden()
          ? h.button
              .class("icon-button", "sidebar-toggle")
              .attrs({ "aria-label": "Toggle sidebar", "data-sidebar-toggle": "", "data-tip": withKeys("Toggle sidebar", keysOf("shell.toggle-sidebar")) })
              .on("click", () => (layout.toggleSidebar(), undefined))
              .children(SidebarIcon(h))
          : null,
      ),
    );
    const rename = plugin.action("rename the thread", (sessionId: string, title: string) => threads.rename(sessionId, title));
    /**
     * The header's title in place, starting at `draft`: each keystroke goes to `move`, Enter or leaving it renames, and
     * Escape leaves it as it was.
     */
    const RenameInput = view<{ readonly draft: string; readonly move: (event: TitleEvent) => void }>("RenameInput", (h, props, model) => {
      const now = latest(model, "props", props);
      return h.input
        .class("main-rename")
        .attr("aria-label", "Thread title")
        .on("input", ({ value }) => (props.move({ _tag: "Typed", draft: value }), undefined))
        .onMount(
          ref<HTMLInputElement>((input) => {
            input.value = now().draft;
            queueMicrotask(() => {
              input.focus();
              input.select();
            });
            const commit = () => now().move({ _tag: "Committed" });
            const keydown = (event: KeyboardEvent) => {
              if (event.key === "Enter") commit();
              else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                now().move({ _tag: "Cancelled" });
              }
            };
            input.addEventListener("keydown", keydown);
            input.addEventListener("blur", commit);
            return () => {
              input.removeEventListener("keydown", keydown);
              input.removeEventListener("blur", commit);
            };
          }),
        );
    });
    header(
      "thread.title",
      10,
      "start",
      view("ThreadTitle", (h, _props, model) => {
        /**
         * Edited in place for one thread (`Title`), with what was typed: another thread shown, or the page gone, commits
         * it for the thread it was for, as leaving the field does, whatever events the browser sends as the field goes.
         */
        const title = local<Title>(model, "title", SHOWING);
        const move = (event: TitleEvent) => {
          const next = titleAfter(peek(title), event);
          set(title, next.title);
          if (next.rename !== undefined) rename(next.rename.sessionId, next.rename.title);
        };
        owned(model, "title", () => {
          watch(threads.activeId, (sessionId) => move({ _tag: "ThreadShown", sessionId }), { defer: true });
          onCleanup(() => move({ _tag: "Committed" }));
        });
        const cwd = workspace.workingDir();
        const shown = get(title);
        const session = shown._tag === "Renaming" && shown.sessionId === threads.activeId() ? threads.active() : undefined;
        // The project by its folder's name, the full path on hover: `lemma / Fix the build`.
        return h.div.class("main-title").children(
          !workspace.isStandalone(cwd) && cwd
            ? [
                h.span.class("main-project", "tw:truncate").attr("data-tip", tildePath(cwd, client.info()?.home)).children(workspace.projectName(cwd)),
                h.span.class("main-sep").attr("aria-hidden", "true").children("/"),
              ]
            : null,
          session === undefined || shown._tag !== "Renaming"
            ? h.h1
                .class("tw:truncate")
                .on("dblclick", () => {
                  const active = threads.active();
                  if (active !== undefined) move({ _tag: "Asked", sessionId: active.id, title: active.title ?? "" });
                  return undefined;
                })
                .children(unknown() !== undefined ? "No thread here" : threads.activeId() === undefined ? "Thread" : sessionTitle(threads.active()))
            : RenameInput(h, { key: session.id, props: { draft: shown.draft, move } }),
        );
      }),
    );
    // First of the header's end: it comes and goes, and at the outer edge nothing beside it moves when it does.
    header(
      "thread.running",
      -20,
      "end",
      view("RunningChip", (h) => (threads.busy() ? h.span.class("busy-chip").children(Spinner(h), " Running") : null)),
    );

    // The inspection pane's switch, last, beside where it opens; while it is open, its own head has the switch.
    header("thread.inspect", 30, "end", inspector.Switch);
    // The thread card's switch. The thread's actions are its row's menu in the sidebar (a right-click), and the palette's.
    header(
      "thread.card",
      15,
      "end",
      view("CardToggle", (h) =>
        started()
          ? h.button
              .class("icon-button", "card-toggle", cardOpen() && "on")
              .attrs({
                "aria-label": "Thread details",
                "aria-pressed": String(cardOpen()),
                "data-tip": cardOpen() ? "Hide thread details" : "Show thread details",
              })
              .on("click", () => (toggleCard(), undefined))
              .children(LogIcon(h))
          : null,
      ),
    );
    // Its own row: what the thread has cost, after the others' (its mode, where it works, its context).
    slots.add(ThreadCard, { id: "thread.cost", order: 100, group: "usage", component: makeCostRow(threads) });
    /** The card's groups, in the order their first rows come. */
    const cardGroups = memo(() => [...new Set(slots.list(ThreadCard).map((row) => row.group ?? row.id))]);

    /** The inspection pane's share of the page once its edge is dragged, kept across reloads; the page narrows it to leave the chat room. */
    const kept = Number(load(SHARE_KEY));
    const [share, setShare] = signal<number | undefined>(kept > 0 && kept < 1 ? kept : undefined);
    const resetShare = () => {
      setShare(undefined);
      save(SHARE_KEY, undefined);
    };

    const Main = view("ThreadPage", (h, _props, model) => {
      /** The page's and the chat's elements, once placed. */
      const dom = peek(local<{ page?: HTMLElement; chat?: HTMLElement }>(model, "dom", () => ({})));
      /** The pane's edge: this page's own, so a page drawn anew (back from Settings, left mid-drag) starts still. */
      const edge = local<Edge>(model, "edge", IDLE);
      /** Moves the edge; a drag that ends keeps the share it left. */
      const moveEdge = (event: EdgeEvent) => {
        const before = peek(edge);
        const after = edgeAfter(before, event);
        if (after === before) return;
        set(edge, after);
        if (after._tag === "Idle") save(SHARE_KEY, untrack(share)?.toString());
      };
      owned(model, "edge", () => {
        // No edge, no drag: the pane closing or filling the page ends one under way, as its edge goes with no release.
        effect(() => {
          if (!inspector.open() || inspector.maximized()) untrack(() => moveEdge({ _tag: "Gone" }));
        });
        // Nor does the page going mid-drag (⌘, to Settings) release it: the drag ends with the page.
        onCleanup(() => moveEdge({ _tag: "Gone" }));
      });
      const pageWidth = () => dom.page?.getBoundingClientRect().width ?? 0;
      /** The pane `width` px wide, as its share of the page, leaving the chat its least. */
      const widen = (width: number) => {
        const next = shareOf(width, pageWidth());
        if (next !== undefined) setShare(next);
      };
      /** Its edge's drag sets its share from the pointer, until its pointer is released, cancelled, or its capture lost. */
      const resize = (event: PointerEvent) => {
        const { pointerId } = event;
        const started = dragEdge(event, {
          move: (moved) => widen((dom.page?.getBoundingClientRect().right ?? 0) - moved.clientX),
          end: () => moveEdge({ _tag: "Released", pointerId }),
        });
        if (started) moveEdge({ _tag: "Pressed", pointerId });
      };
      const resizeTo = (width: number) => {
        widen(width);
        save(SHARE_KEY, share()?.toString());
      };
      const most = () => mostOf(pageWidth());
      const unknownId = unknown();
      const item = main();
      /** A new thread, nothing sent yet: its prompt in the middle of the page, over what it starts with (`ThreadStart`). */
      const starting = threads.blank() && unknownId === undefined && item?.composer === true;
      return h.main
        .class("main", get(edge)._tag === "Dragging" && "resizing", inspector.maximized() && "maximized")
        .onMount(
          ref<HTMLElement>((element) => {
            dom.page = element;
            setDrawn((count) => count + 1);
            return () => setDrawn((count) => count - 1);
          }),
        )
        .children(
          // Out of sight while the pane fills the page, so focus does not go into it.
          h.section
            .class("thread-chat", starting && "starting")
            .attr("inert", inspector.maximized() ? "" : undefined)
            .onMount(
              ref<HTMLElement>((element) => {
                dom.chat = element;
              }),
            )
            .children(
              h.header
                .class("main-head")
                .children(
                  Each(h, { slot: ThreadHeader, filter: (each) => each.side === "start" }),
                  h.span.class("spacer"),
                  Each(h, { slot: ThreadHeader, filter: (each) => each.side === "end" }),
                ),
              cardOpen() && started() && unknownId === undefined
                ? h.aside
                    .class("menu", "thread-card")
                    .attr("aria-label", "Thread details")
                    .children(
                      cardGroups().map((group) =>
                        h.div
                          .key(group)
                          .class("thread-card-group")
                          .children(Each(h, { slot: ThreadCard, filter: (row) => (row.group ?? row.id) === group })),
                      ),
                    )
                : null,
              unknownId !== undefined
                ? h.div
                    .class("thread-unknown")
                    .children(
                      h.h2("No thread here"),
                      h.p
                        .class("muted")
                        .children(
                          "The host has no thread ",
                          h.code(unknownId),
                          ": it may have been deleted. ",
                          h.a.attr("href", router.href(NewThreadRoute, {})).children("Start a new thread"),
                        ),
                    )
                : item === undefined
                  ? h.div.class("scroller")
                  : Contained(h, { slot: Views, item, component: item.component }),
              unknownId === undefined && item?.composer === true
                ? h.div
                    .class("composer-dock")
                    // The composer lies over the view's bottom: its height, for the view to pad its end by and scroll under it.
                    .onMount(
                      ref<HTMLDivElement>((element) => {
                        const observer = new ResizeObserver(() => dom.chat?.style.setProperty("--composer-height", `${element.offsetHeight}px`));
                        observer.observe(element);
                        return () => {
                          observer.disconnect();
                          dom.chat?.style.removeProperty("--composer-height");
                        };
                      }),
                    )
                    .children(First(h, { slot: ComposerRegion }), starting ? h.div.class("thread-start").children(Each(h, { slot: ThreadStart })) : null)
                : null,
            ),
          unknownId === undefined && inspector.open() ? inspector.Pane(h, { props: { share: share(), resize, resizeTo, reset: resetShare, most } }) : null,
        );
    });
    // A thread whose log is damaged reads up to the damage and takes no prompts: the composer says so, and goes on in a
    // fork of it, from its last event that reads (`sessions.fork`).
    const damaged = () => threads.active()?.damaged;
    slots.add(ComposerTakeovers, {
      id: "thread-view.damaged",
      sessionId: () => (damaged() === undefined ? undefined : threads.activeId()),
      key: () => `damaged:${threads.activeId() ?? ""}`,
      banner: view("DamagedBanner", (h) =>
        h.div
          .class("thread-damaged")
          .attr("role", "status")
          .children(
            h.strong("This thread's log is damaged"),
            h.span
              .class("muted")
              .children(
                " ",
                `at line ${damaged()?.line ?? ""} (${damaged()?.reason ?? ""}). It reads up to there and takes no prompts; fork it to go on from its last event.`,
              ),
          ),
      ),
      waiting: view("DamagedWaiting", (h) => h.span.class("muted").children("This thread's log is damaged: it takes no prompts.")),
      text: () => "",
      setText: () => {},
      placeholder: () => "Read-only",
      readOnly: () => true,
      submit: () => void threads.fork(),
      submitLabel: () => "Fork and go on",
      canSubmit: () => threads.active()?.leaf !== undefined,
    });

    slots.add(Pages, { id: "thread-view.new", route: NewThreadRoute, component: Main });
    slots.add(Pages, {
      id: "thread-view",
      route: ThreadRoute,
      component: Main,
      preload: (match) => {
        if (isRoute(match, ThreadRoute)) threads.preload(match.params.id);
      },
    });
    return { pane: inspector.service };
  },
});
