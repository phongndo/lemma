import { load, save } from "@lemma/web/storage";
import { dragEdge } from "@lemma/web/drag";
import { onLookChange, tokenColor } from "@lemma/web/paint";
import { Actions } from "@lemma/actions";
import { Docks, FRAME_CONTRACT, Layers, Layout, MainRegion, SidebarRegion, nothingFocused } from "@lemma/frame";
import { Contained, Each, Root, Slots, defineWebPlugin, ref, signal, view } from "@lemma/web";
import { iconView } from "@lemma/look";
import styles from "./shell.css?inline";

const WIDTH_KEY = "lemma.sidebar.width";
const COLLAPSED_KEY = "lemma.sidebar.collapsed";
const DEFAULT_WIDTH = 264;
const MIN_WIDTH = 208;
const MAX_WIDTH = 400;
/** What ← and → move its edge by, while it has focus. */
const WIDTH_STEP = 16;
/** The conversation keeps at least this much room. */
const MIN_MAIN = 560;
/** A drawer leaves this much of the page beside it, to close it by. */
const DRAWER_GAP = 48;
const NARROW = "(max-width: 820px)";
/** How long focus waits for the frame to draw a change, when the change draws nothing. */
const SETTLE_MS = 100;
/** The controls that toggle the sidebar (`LayoutService.toggleSidebar`). */
const TOGGLES = "[data-sidebar-toggle]";
const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

/** It shows and can take focus: connected, drawn, enabled, and not in an inert part of the page. */
const focusable = (element: Element | null | undefined): element is HTMLElement =>
  element instanceof HTMLElement &&
  !nothingFocused(element) &&
  element.isConnected &&
  !element.matches(":disabled") &&
  element.checkVisibility() &&
  element.closest("[inert]") === null;

/** Chromium's Window Controls Overlay: a desktop window (Electron) whose own controls sit over the page's top-left. */
interface ControlsOverlay extends EventTarget {
  readonly visible: boolean;
}
const controlsOverlay = (navigator as { windowControlsOverlay?: ControlsOverlay }).windowControlsOverlay;
/** The desktop app's window controls (Windows, Linux), which take the page's colors. */
const titleBarBridge = (window as Window & { lemmaDesktop?: { readonly titleBar?: { readonly setColors: (background: string, symbols: string) => void } } })
  .lemmaDesktop?.titleBar;

const clampWidth = (width: number) => Math.round(Math.max(MIN_WIDTH, Math.min(width, MAX_WIDTH, Math.max(MIN_WIDTH, window.innerWidth - MIN_MAIN))));

/**
 * The page's frame: a bar across the top, the sidebar region (resizable,
 * collapsible, a drawer on narrow screens), the main region, and every layer
 * over them. It fills the `root` slot; each region is whatever plugin fills
 * it, so any can be left empty or replaced.
 */
export default defineWebPlugin({
  id: "frame.shell",
  implements: [FRAME_CONTRACT],
  styles,
  requires: { slots: Slots },
  provides: { layout: Layout },
  setup: ({ slots }, plugin) => {
    const [drawer, setDrawer] = signal(false);
    // The chosen width survives a narrower window; only the displayed width is clamped.
    const [chosen, setChosen] = signal(Number(load(WIDTH_KEY)) || DEFAULT_WIDTH);
    const [viewport, setViewport] = signal(window.innerWidth);
    const [collapsed, setCollapsed] = signal(load(COLLAPSED_KEY) === "1");
    const [resizing, setResizing] = signal(false);
    const [titlebar, setTitlebar] = signal(controlsOverlay?.visible === true);
    // The window's controls look like the heads they sit in: the page's background and muted text, as its look changes.
    if (titleBarBridge !== undefined) {
      const bridge = titleBarBridge;
      const tell = () => bridge.setColors(tokenColor("--bg"), tokenColor("--text-2"));
      tell();
      plugin.onCleanup(onLookChange(tell));
    }
    const narrowQuery = window.matchMedia(NARROW);
    const [narrow, setNarrow] = signal(narrowQuery.matches);
    plugin.listen(narrowQuery, "change", () => {
      setNarrow(narrowQuery.matches);
      // Wide again, the sidebar is in place, so no drawer is open over the page.
      if (!narrowQuery.matches) closeDrawer();
      // Focus in what the change hides (the sidebar, a closed drawer now; a header's toggle as it comes back) goes to the toggle in sight.
      refocus();
    });
    const sidebarHidden = () => slots.first(SidebarRegion) !== undefined && (narrow() ? !drawer() : collapsed());
    const width = () => {
      const room = viewport();
      // A drawer is over the page, not beside it: it leaves the page no room to keep, only a strip to close it by.
      return narrow() ? Math.round(Math.min(Math.max(MIN_WIDTH, Math.min(chosen(), MAX_WIDTH)), room - DRAWER_GAP)) : clampWidth(chosen());
    };
    /** The widest it can be dragged to in this window. */
    const maxWidth = () => {
      viewport();
      return clampWidth(MAX_WIDTH);
    };
    const setCollapsedSaved = (value: boolean) => {
      setCollapsed(value);
      save(COLLAPSED_KEY, value ? "1" : undefined);
    };
    /** The frame, whose toggles take focus the sidebar's going or coming leaves on nothing; the sidebar's box, which an opened drawer puts focus in. */
    let frame: HTMLDivElement | undefined;
    let box: HTMLDivElement | undefined;
    /**
     * Runs `run` once the frame has drawn what a change just set: the view draws in a later task, not as the change is
     * made. It waits for the frame's own boxes to change (a class, `inert`, a box added or removed), not what fills them,
     * or for `SETTLE_MS` when the change draws nothing there.
     */
    const afterDraw = (run: () => void) => {
      const target = frame;
      if (target === undefined) return queueMicrotask(run);
      let done = false;
      const once = () => {
        if (done) return;
        done = true;
        observer.disconnect();
        cancel();
        run();
      };
      const observer = new MutationObserver(once);
      const own = { attributes: true, attributeFilter: ["class", "inert"] };
      for (const each of target.children) {
        observer.observe(each, { ...own, childList: true });
        for (const child of each.children) observer.observe(child, own);
      }
      const cancel = plugin.after(SETTLE_MS, once, { name: "refocus" });
    };
    /**
     * Focus the sidebar's coming or going left on nothing (its own toggle hidden with it, a header's taken away) goes to
     * `to` if it still shows, else to the toggle in sight. Focus somewhere that still shows stays there.
     */
    const refocus = (to?: HTMLElement) => {
      const attempt = () => {
        if (focusable(document.activeElement)) return true;
        const next = focusable(to) ? to : [...(frame?.querySelectorAll(TOGGLES) ?? [])].find(focusable);
        next?.focus({ preventScroll: true });
        return next !== undefined;
      };
      // A header's toggle that comes back is drawn by its own view, which may draw after the frame: one more try for it.
      afterDraw(() => void (attempt() || plugin.after(SETTLE_MS, () => void attempt(), { name: "refocus" })));
    };
    /** What had focus as the drawer opened, which gets it back as the drawer closes. */
    let opener: HTMLElement | undefined;
    const openDrawer = () => {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      setDrawer(true);
      // The page beside it and the docks under it are inert while it is open, so focus goes in and Tab stays there, and
      // in what shows over it (a toast, a notice).
      afterDraw(() => [...(box?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].find(focusable)?.focus({ preventScroll: true }));
    };
    const closeDrawer = () => {
      if (!drawer()) return;
      setDrawer(false);
      refocus(opener);
      opener = undefined;
    };
    /** On narrow screens the sidebar is a drawer; otherwise it collapses in place. */
    const toggleSidebar = () => {
      if (narrow()) return drawer() ? closeDrawer() : openDrawer();
      const had = document.activeElement;
      setCollapsedSaved(!collapsed());
      if (!nothingFocused(had)) refocus();
    };

    slots.add(Actions, {
      id: "shell.toggle-sidebar",
      order: 4,
      title: "Toggle sidebar",
      category: "View",
      icon: iconView("sidebar"),
      keys: "mod+b",
      run: toggleSidebar,
    });
    slots.add(Actions, {
      id: "shell.close-drawer",
      title: "Close the sidebar",
      hidden: true,
      keys: "escape",
      whileTyping: true,
      // Open, the drawer covers the page, so Escape closes it before it reaches what is under it (settings, a turn).
      order: -30,
      when: drawer,
      run: closeDrawer,
    });

    const startResize = (event: PointerEvent) => {
      const startX = event.clientX;
      const startWidth = width();
      const started = dragEdge(event, {
        move: (next) => setChosen(clampWidth(startWidth + next.clientX - startX)),
        end: () => {
          setResizing(false);
          save(WIDTH_KEY, String(chosen()));
        },
      });
      if (started) setResizing(true);
    };
    const resetWidth = () => {
      setChosen(DEFAULT_WIDTH);
      save(WIDTH_KEY, undefined);
    };
    /** Its edge from the keys: ← and → narrow and widen it a step, Enter puts it back, as a double-click does. */
    const resizeKeys = (event: KeyboardEvent) => {
      // With a modifier, an arrow is someone else's (a word, back): only a plain one moves the edge.
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "Enter") {
        event.preventDefault();
        return resetWidth();
      }
      const by = event.key === "ArrowLeft" ? -WIDTH_STEP : event.key === "ArrowRight" ? WIDTH_STEP : undefined;
      if (by === undefined) return;
      event.preventDefault();
      setChosen(clampWidth(width() + by));
      save(WIDTH_KEY, String(chosen()));
    };

    const drawerOpen = () => narrow() && drawer();

    /** The rail's own listeners, which need the event: a drag captures the pointer, and the keys it takes go no further. */
    const rail = (element: HTMLElement) => {
      const down = (event: PointerEvent) => startResize(event);
      element.addEventListener("pointerdown", down);
      element.addEventListener("keydown", resizeKeys);
      return () => {
        element.removeEventListener("pointerdown", down);
        element.removeEventListener("keydown", resizeKeys);
      };
    };
    /** The frame's element, and the window's size and controls, heard while it is drawn. */
    const placeFrame = (element: HTMLDivElement) => {
      frame = element;
      const stops = [plugin.listen(window, "resize", () => void setViewport(window.innerWidth))];
      if (controlsOverlay !== undefined) stops.push(plugin.listen(controlsOverlay, "geometrychange", () => void setTitlebar(controlsOverlay.visible === true)));
      return () => {
        for (const stop of stops) stop();
        if (frame === element) frame = undefined;
      };
    };
    const placeBox = (element: HTMLDivElement) => {
      box = element;
      return () => {
        if (box === element) box = undefined;
      };
    };

    /** One object, so the region's item draws again only for what it reads. */
    const sidebarProps = { onPick: closeDrawer };
    const Shell = view("Shell", (h) => {
      const sidebar = slots.first(SidebarRegion);
      const main = slots.first(MainRegion);
      return h.div
        .class("frame")
        .onMount(ref(placeFrame))
        .children(
          h.div
            .class("app", drawer() && "drawer-open", (collapsed() || sidebar === undefined) && "sidebar-collapsed", resizing() && "resizing")
            .style({ "--sidebar": `${width()}px` })
            .attr("data-titlebar", titlebar() ? "" : undefined)
            .children(
              sidebar === undefined
                ? null
                : [
                    // The shell owns the sidebar's box (width, collapse, drawer); whatever fills the region only fills it.
                    // A closed drawer is out of sight, so out of reach too: Tab passes it by.
                    h.div
                      .key("sidebar-slot")
                      .class("sidebar-slot")
                      .attr("inert", narrow() && !drawer() ? "" : undefined)
                      .onMount(ref(placeBox))
                      .children(Contained(h, { slot: SidebarRegion, item: sidebar, component: sidebar.component, props: sidebarProps })),
                    h.div
                      .key("sidebar-rail")
                      .class("sidebar-rail")
                      .attrs({
                        role: "separator",
                        "aria-orientation": "vertical",
                        "aria-label": "Resize sidebar",
                        "aria-valuenow": String(width()),
                        "aria-valuemin": String(MIN_WIDTH),
                        "aria-valuemax": String(maxWidth()),
                        tabindex: "0",
                        "data-tip": "Drag to resize · double-click to reset",
                      })
                      .on("dblclick", () => (resetWidth(), undefined))
                      .onMount(ref(rail)),
                  ],
              drawer()
                ? h.div
                    .key("scrim")
                    .class("scrim")
                    .on("click", () => (closeDrawer(), undefined))
                : null,
              h.div
                .key("main-col")
                .class("main-col")
                .attr("inert", drawerOpen() ? "" : undefined)
                .children(main === undefined ? null : Contained(h, { slot: MainRegion, item: main, component: main.component })),
              Each(h, { slot: Layers }),
            ),
          // Docked under the app, which shrinks to the space left: each dock sizes itself; out of reach under an open drawer.
          h.div
            .class("docks")
            .attr("inert", drawerOpen() ? "" : undefined)
            .children(Each(h, { slot: Docks })),
        );
    });
    slots.add(Root, { id: "shell", phase: "default", component: Shell });
    return { layout: { sidebarHidden, toggleSidebar, closeDrawer } };
  },
});
