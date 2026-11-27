import { AutoScroller, defaultPreset, DragDropManager, Feedback, PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { Accessibility } from "@dnd-kit/dom";
import { isSortable, Sortable } from "@dnd-kit/dom/sortable";
import { RestrictToHorizontalAxis } from "@dnd-kit/abstract/modifiers";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";
import { loadJson, save } from "@lemma/web/storage";
import { withKeys } from "@lemma/web/keys";
import { ThreadHolds, Views } from "@lemma/threads";
import { ThreadRoute } from "@lemma/sessions";
import { Contained, effect, get, latest, local, memo, on, onUnmount, peek, ref, set, signal, untrack, view } from "@lemma/web";
import type { Content, LiveH, RouterService, SlotsService } from "@lemma/web";
import type { PaneService, ThreadView, ThreadsService } from "@lemma/threads";
import { MaximizeIcon, MinimizeIcon, PlusIcon, Popover, PopoverPart, SidebarIcon, XIcon } from "@lemma/look";
import {
  EMPTY,
  LEAST,
  freshId,
  moved,
  onlyTab,
  paneOf,
  pruned,
  readPanes,
  showing,
  toggled,
  withPane,
  withTab,
  withoutRightOf,
  withoutTab,
  withoutTabs,
} from "./pane.ts";
import type { PaneState, Panes, Shows, Tab } from "./pane.ts";

const PANES_KEY = "lemma.threads.view.panes";
/** How far ← or → moves the pane's edge, focused, in px. */
const EDGE_STEP = 16;

/** Where an element was among its siblings, to put it back. */
interface Place {
  readonly element: Element;
  readonly before: Element | null;
  readonly after: Element | null;
  readonly parent: Element | null;
}
const placeOf = (element: Element): Place => ({
  element,
  before: element.previousElementSibling,
  after: element.nextElementSibling,
  parent: element.parentElement,
});
const putBack = ({ element, before, after, parent }: Place) => {
  if (before !== null && element.previousElementSibling !== before) before.insertAdjacentElement("afterend", element);
  else if (after !== null && element.nextElementSibling !== after) after.insertAdjacentElement("beforebegin", element);
  else if (before === null && after === null && parent !== null) parent.appendChild(element);
};

/**
 * The tabs' drag along the strip to another place among them, as the thread tabs do: the tab follows the pointer, the
 * others make room, and `move` keeps the new order on the drop; `onStart` hears which was picked up. The tab dragged
 * goes back to its place in the DOM as it drops, before `move` reorders the tabs, so the strip stays the view's to draw.
 */
const sortableTabs = (options: {
  readonly list: () => HTMLElement | undefined;
  readonly move: (id: string, index: number) => void;
  readonly onStart: (id: string) => void;
  /** The tab picked up, until it drops. */
  readonly dragging: (id: string | undefined) => void;
}): DragDropManager => {
  const manager = new DragDropManager({
    sensors: [
      PointerSensor.configure({
        activationConstraints: (event) => [new PointerActivationConstraints.Distance({ value: event.pointerType === "touch" ? 8 : 4 })],
        // Its close button keeps its own pointer.
        preventActivation: (event) => event.target instanceof Element && event.target.closest(".thread-inspector-close") !== null,
      }),
    ],
    modifiers: [RestrictToHorizontalAxis, RestrictToElement.configure({ element: () => options.list() ?? null })],
    plugins: [
      ...defaultPreset.plugins.filter((plugin) => plugin !== Accessibility),
      AutoScroller.configure({ acceleration: 8, threshold: { x: 0.05, y: 0 } }),
      Feedback.configure({ dropAnimation: null }),
    ],
  });
  let place: Place | undefined;
  manager.monitor.addEventListener("beforedragstart", (event) => {
    const source = event.operation.source;
    if (isSortable(source) && source.element !== undefined) place = placeOf(source.element);
  });
  manager.monitor.addEventListener("dragstart", (event) => {
    const source = event.operation.source;
    if (source === null) return;
    options.dragging(source.id.toString());
    options.onStart(source.id.toString());
  });
  manager.monitor.addEventListener("dragend", (event) => {
    if (place !== undefined) putBack(place);
    place = undefined;
    options.dragging(undefined);
    const source = event.operation.source;
    if (event.canceled || !isSortable(source) || source.initialIndex === source.index) return;
    options.move(source.id.toString(), source.index);
  });
  return manager;
};

/**
 * A menu of views as keys reach it: its button, while drawn, holds what opens it (`hold`), and its items, while drawn,
 * what closes it (`shown`). One asked for before its button is drawn (the pane opening for it) opens once it is.
 */
interface Opener {
  /** Opens the menu, or closes it while it is open; false when no menu opens from here (none is drawn, or one opens only from its button). */
  readonly toggle: () => boolean;
  /** Opens the menu once its button is drawn. */
  readonly request: () => void;
  readonly hold: (open: () => void) => () => void;
  readonly shown: (close: () => void) => () => void;
}

const opener = (): Opener => {
  let held: (() => void) | undefined;
  let closer: (() => void) | undefined;
  /** The menu's items drawn: what closes it is held while any is. */
  let items = 0;
  let asked = false;
  return {
    toggle: () => {
      asked = false;
      // Read first: closing the menu lets go of what closes it.
      const [close, open] = [closer, held];
      if (close !== undefined) close();
      else open?.();
      return close !== undefined || open !== undefined;
    },
    request: () => {
      asked = true;
    },
    hold: (open) => {
      held = open;
      if (asked) {
        asked = false;
        open();
      }
      return () => {
        if (held === open) held = undefined;
      };
    },
    shown: (close) => {
      closer = close;
      items++;
      return () => {
        items--;
        if (items === 0) closer = undefined;
      };
    },
  };
};

/** What `view` makes, with props `P`. */
type ViewOf<P extends object> = ReturnType<typeof view<P>>;

export interface Inspector {
  readonly service: PaneService;
  /** The shown thread's pane is open, at one of its tabs. */
  readonly open: () => boolean;
  readonly maximized: () => boolean;
  /** The views it can show: the thread's views after the first. */
  readonly views: () => readonly (ThreadView & { readonly id: string })[];
  /** The view of the tab shown. */
  readonly shownView: () => string | undefined;
  /** Opens the pane at the tab it showed last, or closes it; with no tab, offers the views instead (`offer`). */
  readonly toggle: () => void;
  /**
   * Offers the views to open in a new tab, or stops offering them: the pane's + menu, or, while it is closed with no
   * tab, its switch's. Where no menu can offer them (no popover is drawn), the first view opens.
   */
  readonly offer: () => void;
  readonly maximize: () => void;
  /** Shows `view`: the tab shown when it is one of it, else its first tab, else a new one. */
  readonly showView: (view: string) => void;
  /** A tab shows, and focus is in the pane, or in what the tab's view draws over it (`data-pane-tab`). */
  readonly focused: () => boolean;
  readonly closeShown: () => void;
  /**
   * The pane beside the chat, its `share` of the page wide (until its edge is dragged, its stylesheet's width) unless
   * it fills the page; `resize` starts a drag of its edge, `resizeTo` makes it a width (px) from its edge's keys, and
   * `reset` (a double-click on it, or Enter) gives it its first width. `most` is the widest it can be (px). Drawn
   * `Pane(h, { props })`.
   */
  readonly Pane: ViewOf<PaneProps>;
  /** The thread header's switch while the pane is closed: opens it, or, with no tab, its menu of views. */
  readonly Switch: ViewOf<{}>;
}

export interface PaneProps {
  readonly share: number | undefined;
  readonly resize: (event: PointerEvent) => void;
  readonly resizeTo: (width: number) => void;
  readonly reset: () => void;
  readonly most: () => number;
}

interface TabItemProps {
  readonly tab: Tab;
  readonly view: ThreadView;
  readonly index: number;
}

/**
 * Each thread's inspection pane, as T3 Code's right panel: the thread's own tabs, which views open in (its + menu,
 * each view's letter there), shown one at a time; a tab closes from its ×, a middle click, or its right-click menu,
 * and drags to another place. Closing the last tab closes the pane, and it never opens empty: with no tab, its switch
 * offers the views, by letter too. It may fill the page. Kept across reloads, per thread.
 */
export function createInspector(deps: {
  readonly threads: ThreadsService;
  readonly slots: SlotsService;
  readonly router: RouterService;
  /** Where focus goes when the pane closes from within: the composer. */
  readonly focusChat: () => void;
  /** The key an action runs on, as Settings › Keyboard binds it, for a button's tip. */
  readonly keysOf: (action: string) => string | undefined;
  /** A menu of views opened. */
  readonly menuOpened: () => void;
}): Inspector {
  const { threads, slots, router, keysOf } = deps;
  /** The tips' keys, read once for every tab. */
  const closeKeys = memo(() => keysOf("thread.inspect-close-tab"));
  const inspectKeys = memo(() => keysOf("thread.inspect"));
  const newTabKeys = memo(() => keysOf("thread.inspect-new-tab"));
  const views = () => slots.list(Views).slice(1);
  const viewOf = (tab: Tab) => views().find((item) => item.id === tab.view);
  const shows: Shows = (tab) => viewOf(tab) !== undefined;

  const [panes, setPanes] = signal<Panes>(readPanes(loadJson<unknown>(PANES_KEY, {}, (_value): _value is unknown => true)));
  effect(on(panes, (next) => save(PANES_KEY, JSON.stringify(next)), { defer: true }));
  // A thread with tabs in its pane (a browser page, a trace) is kept, though nothing has been sent in it yet.
  slots.add(ThreadHolds, { id: "thread-view.pane", holds: (thread) => paneOf(panes(), thread).tabs.length > 0 });
  // A deleted thread's pane goes with it.
  effect(() => {
    if (!threads.loaded()) return;
    const known = new Set(threads.list().map((session) => session.id));
    const current = untrack(panes);
    if (Object.keys(current).some((thread) => !known.has(thread))) setPanes(pruned(current, known));
  });

  const thread = () => threads.activeId();
  const state = memo(() => {
    const id = thread();
    return id === undefined ? EMPTY : paneOf(panes(), id);
  });
  const update = (change: (state: PaneState) => PaneState, id = thread()) => {
    if (id !== undefined) setPanes((current) => withPane(current, id, change(paneOf(current, id))));
  };
  /** The shown thread's tabs whose view is on. */
  const tabs = memo(() => state().tabs.filter(shows));
  const open = () => thread() !== undefined && state().open && tabs().length > 0;
  // The tab it showed last, else (that view's plugin off) the first that shows.
  const shown = memo(() => (open() ? (tabs().find((tab) => tab.id === state().active) ?? tabs()[0]) : undefined));
  const maximized = () => open() && state().maximized === true;

  const random = () => Math.random().toString(36).slice(2, 8);
  const openTab = (view: string, background = false, owner = thread()): string | undefined => {
    if (owner === undefined) return undefined;
    const tab: Tab = { id: freshId(untrack(panes), view, random), view };
    update((current) => withTab(current, tab, background), owner);
    return tab.id;
  };
  const show = (id: string) => update((current) => showing(current, id));
  const showView = (view: string) => {
    const of = tabs().filter((tab) => tab.view === view);
    const tab = of.find((candidate) => candidate.id === state().active) ?? of[0];
    if (tab === undefined) openTab(view);
    else show(tab.id);
  };
  /** Focus is in the pane, or in what a view draws over it for the tab shown. */
  const focusInPane = () => {
    const tab = shown();
    const at = document.activeElement;
    return at?.closest(".thread-inspector") != null || (tab !== undefined && at?.closest(`[data-pane-tab="${CSS.escape(tab.id)}"]`) != null);
  };
  /**
   * Closes tabs by `change`. Focus there (or left nowhere, its button gone) goes on to the tab shown next, or to the
   * chat once the pane closes.
   */
  const closing = (change: (state: PaneState) => PaneState) => {
    const refocus = focusInPane() || document.activeElement === null || document.activeElement.localName === "body";
    update(change);
    if (!refocus) return;
    queueMicrotask(() => {
      const next = strip?.querySelector<HTMLElement>(".thread-inspector-tab.shown .thread-inspector-open");
      if (next !== null && next !== undefined) next.focus();
      else if (!open()) deps.focusChat();
    });
  };
  /** The tabs' strip while the pane is drawn. */
  let strip: HTMLDivElement | undefined;
  const closeTab = (id: string) => closing((current) => withoutTab(current, id, shows));
  /** The menus of views: the pane's +, and its switch in the thread's header while it is closed with no tab. */
  const plus = opener();
  const switcher = opener();
  /** What a menu of views offers first, where none can be shown. */
  const openFirst = () => {
    const first = views()[0];
    if (first !== undefined) openTab(first.id);
  };
  const offer = () => {
    if (thread() === undefined) return;
    if (open()) return void (plus.toggle() || openFirst());
    if (tabs().length === 0) return void (switcher.toggle() || openFirst());
    // Closed with tabs: it opens, and its + once drawn.
    plus.request();
    update((current) => toggled(current, shows));
  };
  const toggle = () => {
    if (thread() === undefined) return;
    if (!open() && tabs().length === 0) return offer();
    update((current) => toggled(current, shows));
  };
  /** The pane opens from its switch's menu, whose button goes as it does: drawn, it gives focus to the tab opened. */
  let focusOpened = false;
  const openPicked = (view: string) => {
    focusOpened = true;
    openTab(view);
  };
  const maximize = () => update((current) => ({ ...current, maximized: current.maximized === true ? undefined : true }));
  const move = (id: string, index: number) => update((current) => moved(current, id, index, shows));

  // A view the address names opens in the thread's pane; the address then names the thread alone, as the pane is the
  // thread's. While the view's plugin is off the address is left as it is.
  effect(() => {
    const named = router.matchOf(ThreadRoute)?.params.view;
    const id = thread();
    if (named === undefined || id === undefined || !views().some((item) => item.id === named)) return;
    untrack(() => showView(named));
    router.navigate(threads.href(id), { replace: true });
  });

  const service: PaneService = {
    tabs: memo(() => Object.entries(panes()).flatMap(([owner, pane]) => pane.tabs.map((tab) => ({ id: tab.id, view: tab.view, thread: owner })))),
    open: (view, options) => openTab(view, options?.background === true, options?.thread ?? thread()),
  };

  // ---------------------------------------------------------------- dragging tabs

  /** The tab picked up, until it drops: it is marked `dragging`. */
  const [dragged, setDragged] = signal<string>();
  /** The strip's drag, while the pane is drawn, made for its first tab. */
  let manager: DragDropManager | undefined;
  const managerNow = () =>
    (manager ??= sortableTabs({
      list: () => strip,
      move,
      // A tab picked up shows its view, as a browser's does.
      onStart: show,
      dragging: setDragged,
    }));
  /** Each tab's place in the drag, by its id. */
  const sortables = new Map<string, Sortable>();
  // A tab moved (dropped, or another closed) takes its new place in the drag too.
  effect(() => {
    tabs().forEach((tab, index) => {
      const sortable = sortables.get(tab.id);
      if (sortable === undefined || sortable.index === index) return;
      sortable.index = index;
      if (sortable.manager?.dragOperation.status.idle === true && sortable.transition?.idle === true) sortable.refreshShape();
    });
  });

  // ---------------------------------------------------------------- views

  /** A menu's row for a view: its icon, title, and the letter that picks it while the menu is open. */
  const viewRow = (h: LiveH, item: ThreadView & { readonly id: string }) => [
    Contained(h, { slot: Views, item, component: item.icon }),
    h.span.class("menu-label").children(item.title),
    item.letter === undefined || item.letter === "" ? null : h.kbd.class("thread-inspector-key").children(item.letter.toUpperCase()),
  ];

  /** A menu's views, while it is open: closing it is theirs to hold while any is drawn. */
  const viewItems = (h: LiveH, close: () => void, menu: Opener, pick: (view: string) => void) =>
    views().map((item) =>
      h.button
        .key(item.id)
        .class("menu-item")
        .attrs({ role: "menuitem", "aria-keyshortcuts": item.letter?.toUpperCase() })
        .on("click", () => {
          close();
          pick(item.id);
          return undefined;
        })
        .onMount(ref(() => menu.shown(close)))
        .children(...viewRow(h, item)),
    );

  /**
   * A button's menu of the views, one picked opening in a new tab; a letter picks one too. While the button is drawn,
   * `menu` opens its menu from a key, unless the popover drawing it opens only from its button (takes no `controller`).
   */
  const ViewMenu = view<{
    readonly label: string;
    readonly tip: string;
    readonly trigger: Content;
    readonly triggerClass: string;
    readonly placement: "bottom-start" | "bottom-end";
    readonly menu: Opener;
    readonly pick: (view: string) => void;
  }>("ViewMenu", (h, props, model) => {
    /** What lets go of the menu's opener, once its popover has handed it over. */
    const held = peek(local<{ release?: () => void }>(model, "held", () => ({})));
    onUnmount(model, "held", () => held.release?.());
    return Popover(h, {
      label: props.label,
      tip: props.tip,
      trigger: props.trigger,
      triggerClass: props.triggerClass,
      placement: props.placement,
      // Held once drawn, so a menu asked for as its button appears opens at it.
      controller: (given) => {
        held.release?.();
        held.release = props.menu.hold(given.open);
      },
      onOpen: deps.menuOpened,
      children: (h, close) => viewItems(h, close, props.menu, props.pick),
    });
  });

  /** A tab: its view's icon and name show it, and drag it; its × (on the tab shown, and under the pointer) closes it. */
  const TabItem = view<TabItemProps>("InspectorTab", (h, props, model) => {
    const now = latest(model, "props", props);
    /** What opens its right-click menu, once the menu's popover is drawn. */
    const menu = peek(local<{ open?: () => void }>(model, "menu", () => ({})));
    const label = props.view.label?.(props.tab.id) ?? props.view.title;
    const isShown = shown()?.id === props.tab.id;
    const item = (name: string, enabled: boolean, run: () => void, close: () => void) =>
      h.button
        .class("menu-item")
        .attrs({ role: "menuitem", "aria-disabled": enabled ? undefined : "true" })
        .on("click", () => {
          if (!enabled) return undefined;
          close();
          run();
          return undefined;
        })
        .children(h.span.class("menu-label").children(name));
    return h.div
      .class("thread-inspector-tab", isShown && "shown", dragged() === props.tab.id && "dragging")
      .onMount(
        ref<HTMLDivElement>((element) => {
          const id = now().tab.id;
          const sortable = new Sortable({ id, index: now().index, element }, managerNow());
          sortables.set(id, sortable);
          return () => {
            if (sortables.get(id) === sortable) sortables.delete(id);
            sortable.destroy();
          };
        }),
      )
      .children(
        h.button
          .class("thread-inspector-open")
          .attrs({ "aria-current": isShown ? "true" : undefined, "data-tip": label })
          .on("click", () => (show(props.tab.id), undefined))
          .onMount(
            ref<HTMLButtonElement>((button) => {
              // A middle click closes it, rather than scrolling.
              const down = (event: MouseEvent) => {
                if (event.button === 1) event.preventDefault();
              };
              const aux = (event: MouseEvent) => {
                if (event.button !== 1) return;
                event.preventDefault();
                closeTab(now().tab.id);
              };
              const context = (event: MouseEvent) => {
                event.preventDefault();
                menu.open?.();
              };
              button.addEventListener("mousedown", down);
              button.addEventListener("auxclick", aux);
              button.addEventListener("contextmenu", context);
              return () => {
                button.removeEventListener("mousedown", down);
                button.removeEventListener("auxclick", aux);
                button.removeEventListener("contextmenu", context);
              };
            }),
          )
          .children(
            h.span
              .class("thread-inspector-kind")
              .children(Contained(h, { slot: Views, item: props.view as ThreadView & { readonly id: string }, component: props.view.icon })),
            h.span.class("thread-inspector-label", "tw:truncate").children(label),
          ),
        h.button
          .class("thread-inspector-close")
          .attrs({ "aria-label": `Close ${label}`, "data-tip": isShown ? withKeys("Close", closeKeys()) : "Close" })
          .on("click", () => (closeTab(props.tab.id), undefined))
          .children(XIcon(h)),
        // Opened by a right-click; the trigger itself stays out of sight.
        Popover(h, {
          label: "Tab actions",
          trigger: h.span(),
          triggerClass: "thread-inspector-menu-anchor",
          placement: "bottom-start",
          controller: (handle) => (menu.open = handle.open),
          children: (h, close) => [
            item("Close", true, () => closeTab(props.tab.id), close),
            item("Close others", tabs().length > 1, () => closing((current) => onlyTab(current, props.tab.id, shows)), close),
            item("Close to the right", props.index < tabs().length - 1, () => closing((current) => withoutRightOf(current, props.tab.id, shows)), close),
            item("Close all", true, () => closing((current) => withoutTabs(current, shows)), close),
          ],
        }),
      );
  });

  const Pane = view<PaneProps>("InspectionPane", (h, props, model) => {
    const now = latest(model, "props", props);
    const dom = peek(local<{ aside?: HTMLElement }>(model, "dom", () => ({})));
    // Its edge reads as the pane's width, from its least to its most, measured as the edge is focused, moved, or reset:
    // the window changing meanwhile is read the next time.
    const extent = local<{ readonly now: number; readonly most: number } | undefined>(model, "extent", undefined);
    const measure = () => {
      if (dom.aside !== undefined) set(extent, { now: Math.round(dom.aside.getBoundingClientRect().width), most: Math.round(now().most()) });
    };
    const measured = get(extent);
    return h.aside
      .class("thread-inspector")
      .attr("aria-label", "Inspection pane")
      .style({
        "--pane-width": props.share === undefined ? undefined : `${props.share * 100}%`,
        "--pane-least": `${LEAST.pane}px`,
        "--chat-least": `${LEAST.chat}px`,
      })
      .onMount(
        ref<HTMLElement>((aside) => {
          dom.aside = aside;
          // Opened from its switch's menu: the tab opened takes focus, unless its view took it (the browser's address bar).
          queueMicrotask(() => {
            if (!focusOpened) return;
            focusOpened = false;
            if (!focusInPane()) strip?.querySelector<HTMLElement>(".thread-inspector-tab.shown .thread-inspector-open")?.focus();
          });
          return () => {
            strip = undefined;
            manager?.destroy();
            manager = undefined;
          };
        }),
      )
      .children(
        maximized()
          ? null
          : h.div
              .class("thread-inspector-edge")
              .attrs({
                role: "separator",
                "aria-orientation": "vertical",
                "aria-label": "Resize inspection pane",
                "aria-valuenow": measured === undefined ? undefined : String(measured.now),
                "aria-valuemin": String(LEAST.pane),
                "aria-valuemax": measured === undefined ? undefined : String(measured.most),
                tabindex: "0",
                "data-tip": "Drag to resize · double-click to reset",
              })
              .on("pointerup", () => (measure(), undefined))
              .on("dblclick", () => {
                now().reset();
                measure();
                return undefined;
              })
              .on("focus", () => (measure(), undefined))
              .onMount(
                ref<HTMLDivElement>((edge) => {
                  const down = (event: PointerEvent) => now().resize(event);
                  const keys = (event: KeyboardEvent) => {
                    // With a modifier, an arrow is someone else's (a word, back): only a plain one moves the edge.
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                    const current = now();
                    if (event.key === "Enter") current.reset();
                    else if (event.key === "ArrowLeft" || event.key === "ArrowRight")
                      current.resizeTo(dom.aside!.getBoundingClientRect().width + (event.key === "ArrowLeft" ? EDGE_STEP : -EDGE_STEP));
                    else return;
                    event.preventDefault();
                    measure();
                  };
                  edge.addEventListener("pointerdown", down);
                  edge.addEventListener("keydown", keys);
                  return () => {
                    edge.removeEventListener("pointerdown", down);
                    edge.removeEventListener("keydown", keys);
                  };
                }),
              ),
        h.header.class("main-head", "thread-inspector-head").children(
          h.div
            .class("thread-inspector-tabs")
            .attrs({ role: "group", "aria-label": "Open views" })
            .onMount(
              ref<HTMLDivElement>((element) => {
                strip = element;
              }),
            )
            .children(
              tabs().map((tab, index) => {
                const item = viewOf(tab);
                return item === undefined ? null : TabItem(h, { key: tab.id, props: { tab, view: item, index } });
              }),
            ),
          ViewMenu(h, {
            props: {
              label: "Open a view",
              tip: withKeys("New tab", newTabKeys()),
              trigger: PlusIcon(h),
              triggerClass: "icon-button",
              placement: "bottom-start",
              menu: plus,
              pick: (item) => void openTab(item),
            },
          }),
          h.span.class("spacer"),
          h.button
            .class("icon-button")
            .attrs({
              "aria-label": maximized() ? "Restore inspection pane" : "Maximize inspection pane",
              "aria-pressed": String(maximized()),
              "data-tip": maximized() ? "Restore" : "Maximize",
            })
            .on("click", () => (maximize(), undefined))
            .children(maximized() ? MinimizeIcon(h) : MaximizeIcon(h)),
          h.button
            .class("icon-button", "inspect-toggle")
            .attrs({ "aria-label": "Close inspection pane", "data-tip": withKeys("Close pane", inspectKeys()) })
            .on("click", () => (toggle(), undefined))
            .children(SidebarIcon(h)),
        ),
        (() => {
          const tab = shown();
          const item = tab === undefined ? undefined : viewOf(tab);
          if (tab === undefined || item === undefined) return null;
          return h.div
            .key(tab.id)
            .class("thread-inspector-view")
            .attrs({ role: "region", "aria-label": item.label?.(tab.id) ?? item.title })
            .children(Contained(h, { slot: Views, item, component: item.component, props: { tab: tab.id } }));
        })(),
      );
  });

  /**
   * Last in the thread's header, beside where the pane opens: with no tab, its menu of views is all it opens. With no
   * popover to draw that menu, it is a plain button, which opens the first view (`offer`).
   */
  const Switch = view("InspectorSwitch", (h) => {
    if (thread() === undefined || views().length === 0 || open()) return null;
    return tabs().length === 0 && slots.first(PopoverPart) !== undefined
      ? ViewMenu(h, {
          props: {
            label: "Open inspection pane",
            tip: withKeys("Open a view", inspectKeys()),
            trigger: SidebarIcon(h),
            triggerClass: "icon-button inspect-toggle",
            placement: "bottom-end",
            menu: switcher,
            pick: openPicked,
          },
        })
      : h.button
          .class("icon-button", "inspect-toggle")
          .attrs({ "aria-label": "Open inspection pane", "data-tip": withKeys("Inspection pane", inspectKeys()) })
          .on("click", () => (toggle(), undefined))
          .children(SidebarIcon(h));
  });

  return {
    service,
    open,
    maximized,
    views,
    shownView: () => shown()?.view,
    toggle,
    offer,
    maximize,
    showView,
    focused: () => shown() !== undefined && focusInPane(),
    closeShown: () => {
      const tab = shown();
      if (tab !== undefined) closeTab(tab.id);
    },
    Pane,
    Switch,
  };
}
