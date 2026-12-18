import { dragEdge } from "@lemma/web/drag";
import { radioGroupKey, typing, withKeys } from "@lemma/web/keys";
import { shownKeys, Actions } from "@lemma/actions";
import { Docks } from "@lemma/frame";
import { Client, HostPlugins, Router, Slots, WebPlugins, defineWebPlugin, Contained, effect, get, local, peek, ref, set, signal, view } from "@lemma/web";
import { Devtools, DEVTOOLS_CONTRACT, DevtoolsActionIds, DevtoolsPanels } from "@lemma/devtools/web";
import type { DevtoolsService } from "@lemma/devtools/web";
import { iconView, XIcon } from "@lemma/look";
import styles from "./devtools.css?inline";
import { channelsPanel } from "./channels.ts";
import { EVENTS_PANEL, hostEventsPanel } from "./events.ts";
import { kernelPanels } from "./kernel.ts";
import { panelsOf } from "./lazy.ts";
import { routePanels } from "./routes.ts";

const STATE_KEY = "lemma.devtools";
const TOGGLE_KEYS = "mod+shift+d";
const MIN_HEIGHT = 160;
const HEIGHT = 320;
/** How far ↑ or ↓ moves the dock's top edge, focused. */
const STEP = 16;

interface Saved {
  readonly open: boolean;
  readonly panel?: string | undefined;
  readonly height: number;
}
const load = (): Saved => {
  try {
    return { open: false, height: HEIGHT, ...(JSON.parse(sessionStorage.getItem(STATE_KEY) ?? "{}") as Partial<Saved>) };
  } catch {
    return { open: false, height: HEIGHT };
  }
};

/**
 * The devtools: a panel docked under the app (`mod+shift+d`), whose tabs are
 * the `DevtoolsPanels` items. They look into the app as it runs and never
 * change what it does. Its own panels (the router, the host's events and
 * streams, the channels host plugins serve, and both kernels' plugins, hooks,
 * registries, and inspectors) are added there like any
 * plugin's. Whether they are open, and at which panel, lasts the tab's life.
 */
export default defineWebPlugin({
  id: "devtools.dock",
  implements: [DEVTOOLS_CONTRACT],
  styles,
  requires: { slots: Slots, router: Router, client: Client, webPlugins: WebPlugins, host: HostPlugins },
  provides: { devtools: Devtools },
  setup: ({ slots, router, client, webPlugins, host }, plugin) => {
    const saved = load();
    const [open, setOpen] = signal(saved.open);
    const [panel, setPanel] = signal(saved.panel);
    const [height, setHeight] = signal(saved.height);
    effect(() => {
      try {
        sessionStorage.setItem(STATE_KEY, JSON.stringify({ open: open(), panel: panel(), height: height() }));
      } catch {
        // Storage off: they stay as they are for this page.
      }
    });

    const panels = () => slots.list(DevtoolsPanels);
    const current = () => panels().find((item) => item.id === panel()) ?? panels()[0];

    // The tabs and their panel name each other by ids of the dock's own, one set for each time it is drawn.
    let docks = 0;
    const fit = (next: number) => setHeight(Math.round(Math.min(window.innerHeight * 0.85, Math.max(MIN_HEIGHT, next))));

    const Dock = view("Dock", (h, _props, model) => {
      const resizing = local(model, "resizing", false);
      const id = peek(local(model, "id", () => `devtools-${++docks}`));
      // Its top edge's drag sets its height from the pointer, which the edge holds, so a move over a frame still counts.
      // The edge's own listeners, which need the event: a drag captures the pointer, and the keys it takes go no further.
      const edge = (element: HTMLElement) => {
        const resize = (event: PointerEvent) => {
          if (dragEdge(event, { move: (moved) => fit(window.innerHeight - moved.clientY), end: () => set(resizing, false) })) set(resizing, true);
        };
        const resizeKeys = (event: KeyboardEvent) => {
          const by = event.key === "ArrowUp" ? STEP : event.key === "ArrowDown" ? -STEP : undefined;
          if (by === undefined && event.key !== "Enter") return;
          event.preventDefault();
          // Enter resets it, as a double-click does.
          if (by === undefined) fit(HEIGHT);
          else fit(height() + by);
        };
        element.addEventListener("pointerdown", resize);
        element.addEventListener("keydown", resizeKeys);
        return () => {
          element.removeEventListener("pointerdown", resize);
          element.removeEventListener("keydown", resizeKeys);
        };
      };
      // The tabs are one Tab stop, the shown one's; arrows, Home, and End move between them, as a tab list's do.
      const tabList = (element: HTMLDivElement) => {
        const tabKeys = (event: KeyboardEvent) => {
          // ← → Home End, from the tab focused (not the close button beside them); ↑ and ↓ are a panel's rows'.
          if (event.key === "ArrowUp" || event.key === "ArrowDown") return;
          const item = panels()[radioGroupKey(event as KeyboardEvent & { readonly currentTarget: Element }, undefined, "tab") ?? -1];
          if (item !== undefined) setPanel(item.id);
        };
        element.addEventListener("keydown", tabKeys);
        return () => element.removeEventListener("keydown", tabKeys);
      };
      // "/" (when not typing) and Ctrl/Cmd+F go to the shown panel's filter, as in a browser's devtools, never to the
      // app's (the prompt, the thread's find bar), which leaves a key handled here alone. A panel without one has none.
      const section = (element: HTMLElement) => {
        const findKeys = (event: KeyboardEvent) => {
          const find = event.key === "f" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
          if (!find && !(event.key === "/" && !typing(event.target))) return;
          // A panel with no filter (Hooks) leaves them to the app: its find bar, the prompt.
          const filter = element.querySelector<HTMLInputElement>(":scope > .devtools-body .dt-filter input");
          if (filter === null) return;
          event.preventDefault();
          event.stopPropagation();
          filter.focus();
          filter.select();
        };
        element.addEventListener("keydown", findKeys);
        return () => element.removeEventListener("keydown", findKeys);
      };
      const shown = current();
      // The panel's body is the `.dt-scope`, not the whole dock: a panel is drawn in the vocabulary, and focus on the
      // dock's edge, tabs, or close button is not focus in its table (`:focus-within`), whose selected row stays as it is.
      return h.section
        .class("devtools", get(resizing) && "devtools-resizing")
        .attr("aria-label", "Devtools")
        .style({ height: `${height()}px` })
        .onMount(ref(section))
        .children(
          h.div
            .class("devtools-resize")
            .attrs({
              role: "separator",
              "aria-orientation": "horizontal",
              "aria-label": "Resize the devtools",
              "aria-valuenow": String(height()),
              "aria-valuemin": String(MIN_HEIGHT),
              "aria-valuemax": String(Math.round(window.innerHeight * 0.85)),
              tabindex: "0",
              "data-tip": "Drag to resize · double-click to reset",
            })
            .on("dblclick", () => (fit(HEIGHT), undefined))
            .onMount(ref(edge)),
          h.div
            .class("dt-tabs")
            .attrs({ role: "tablist", "aria-label": "Devtools panels" })
            .onMount(ref(tabList))
            .children(
              ...panels().map((item) =>
                h.button
                  .key(item.id)
                  .class("dt-tab")
                  .attrs({
                    role: "tab",
                    id: `${id}-${item.id}`,
                    "aria-selected": String(shown?.id === item.id),
                    "aria-controls": `${id}-panel`,
                    tabindex: shown?.id === item.id ? "0" : "-1",
                  })
                  .on("click", () => (setPanel(item.id), undefined))
                  .children(item.title),
              ),
              h.span.key("spacer").class("devtools-spacer"),
              h.button
                .key("close")
                .class("dt-close")
                .attrs({
                  "aria-label": "Close the devtools",
                  "data-tip": withKeys("Close", shownKeys({ id: "devtools.toggle", keys: TOGGLE_KEYS }, webPlugins.list())),
                })
                .on("click", () => (setOpen(false), undefined))
                .children(XIcon(h)),
            ),
          h.div
            .class("dt-scope devtools-body")
            .attrs({ role: "tabpanel", id: `${id}-panel`, "aria-labelledby": shown === undefined ? undefined : `${id}-${shown.id}` })
            .children(
              shown === undefined
                ? h.p.class("dt-empty").children("No panels: the plugins that add them are off.")
                : Contained(h, { slot: DevtoolsPanels, item: shown, component: shown.component }),
            ),
        );
    });

    // Docked: the app shrinks to the space above them, as a browser's own devtools do.
    slots.add(Docks, { id: "devtools", component: view("Devtools", (h) => (open() ? Dock(h, {}) : null)) });
    const toggle = (next?: boolean) => setOpen(next ?? !open());
    const [subjects, setSubjects] = signal<Readonly<Record<string, string>>>({});
    slots.add(Actions, {
      id: "devtools.toggle",
      order: 9,
      title: "Toggle devtools",
      category: "Developer",
      keywords: ["inspect", "debug", "routes", "slots", "capabilities"],
      icon: iconView("code"),
      keys: TOGGLE_KEYS,
      whileTyping: true,
      global: true,
      run: () => toggle(),
    });

    const devtools: DevtoolsService = {
      open,
      toggle,
      show: (id: string, subject?: string) => {
        if (subject !== undefined) setSubjects({ ...subjects(), [id]: subject });
        setPanel(id);
        setOpen(true);
      },
      subject: (id: string) => subjects()[id],
      snapshot: () => Object.fromEntries(panels().flatMap((item) => (item.snapshot === undefined ? [] : [[item.id, item.snapshot()]]))),
    };

    // The panels' views load the first time the dock draws one of them; a load that fails is this plugin's fault.
    const panelOf = panelsOf();
    const panelsMade = [
      ...routePanels(panelOf, router, slots, devtools),
      hostEventsPanel(panelOf, client, router, open, plugin.onCleanup),
      channelsPanel(panelOf, client, devtools, plugin.onCleanup),
      ...kernelPanels(panelOf, {
        slots,
        router,
        devtools,
        client,
        lists: { web: webPlugins.list, host: host.list },
        runtime: { web: webPlugins.runtime, host: host.runtime },
        contracts: webPlugins.contracts,
        plugin,
      }),
    ];
    for (const item of panelsMade) slots.add(DevtoolsPanels, item);
    slots.add(Actions, {
      id: DevtoolsActionIds.eventLog,
      order: 10,
      title: "Show host events",
      category: "Developer",
      keywords: ["debug", "events", "stream", "log", "devtools"],
      icon: iconView("log"),
      run: () => devtools.show(EVENTS_PANEL),
    });
    return { devtools };
  },
});
