import { Dialog } from "@lemma/look";
import { ThreadRoute } from "@lemma/sessions";
import type { ThreadViewProps } from "@lemma/threads";
import { effect, latest, memo, onCleanup, owned, ref, ownSignal, view } from "@lemma/web";
import type { Accessor, RouterService, WebPluginContext } from "@lemma/web";
import { loadJson, recordOf, save } from "@lemma/web/storage";
import { generation } from "./frame.ts";
import type { HtmlFrame } from "./frame.ts";
import { NOT_PENDING, assignTab, isRememberedHeights, mergeHeights, pendingAfter, pendingKey, recallHeight, rememberHeight } from "./page.ts";
import type { HeightChange, PageTabs, Pending, PendingEvent, RenderedPage } from "./page.ts";

/** The pane's view of one page: its id in `Views`, and the `view` of a thread's address (`ThreadRoute`) that opens it. */
export const PAGE_VIEW = "page";

const HEIGHTS_KEY = "lemma.tools.html.heights";
const TABS_KEY = "lemma.tools.html.tabs";
/** How long the heights frames take wait before they are stored, so a page settling writes them once. */
const SAVE_MS = 1000;
/** How long a page opened in the pane waits for a tab to take it: with nothing to open the pane, it is let go. */
const PENDING_MS = 2000;

/** A page the chat draws: its call (`ToolBodyProps.id`), which is the page's key, and the page. */
export interface DrawnPage {
  readonly key: string;
  readonly page: RenderedPage;
}

/** What the plugin keeps of the pages it draws, for the chat, the full-screen view, and the pane. */
export interface Pages {
  /** The pages the chat draws now (the shown thread's, on its branch), in the order they were drawn. */
  readonly drawn: Accessor<readonly DrawnPage[]>;
  /** `page` is drawn in the chat, until the returned function is called. */
  readonly draw: (page: DrawnPage) => () => void;
  /** The height `key`'s frame took before at about `width`. */
  readonly known: (key: string, width: number) => number | undefined;
  /** `key`'s frame took `height` at `width`. */
  readonly took: (key: string, width: number, height: number) => void;
  /** The page shown full screen, over the app. */
  readonly viewing: Accessor<DrawnPage | undefined>;
  readonly view: (page: DrawnPage | undefined) => void;
  /** A page can open in the pane: the chat shown is a thread's. */
  readonly canOpenInPane: Accessor<boolean>;
  /** Shows `page` in the shown thread's pane: in the page tab shown there, else its first, else a new one. */
  readonly openInPane: (page: DrawnPage) => void;
  /** The page just opened in the pane, by its key, until the tab shown takes it (`showInTab`). */
  readonly pending: Accessor<string | undefined>;
  /** The page a tab of the pane shows, by its key: one just opened in the pane, else the tab's own. */
  readonly tabPage: (tab: string) => string | undefined;
  /** `tab` shows the page `key` from now on: by default, the one just opened in the pane. */
  readonly showInTab: (tab: string, key?: string) => void;
}

const loadHeights = () => loadJson(HEIGHTS_KEY, [], isRememberedHeights);
const loadTabs = (): PageTabs =>
  loadJson(
    TABS_KEY,
    {},
    recordOf((value): value is string => typeof value === "string"),
  );

/**
 * The pages drawn, as their frames register them; the heights frames took, kept across reloads (`rememberHeight`); the
 * page shown full screen; and which page each of the pane's page tabs shows, kept across reloads. A tab names its page
 * by its call, so a reload finds it again once the chat draws it. What is stored is shared with the app's other
 * windows: each lays what it changed over what is stored when it writes, and reads what another wrote.
 */
export function createPages(deps: {
  readonly router: RouterService;
  readonly after: (ms: number, run: () => void) => void;
  readonly listen: (target: EventTarget, type: string, listener: (event: Event) => void) => void;
}): Pages {
  const { router } = deps;
  const [drawn, setDrawn] = ownSignal<readonly DrawnPage[]>([]);
  let heights = loadHeights();
  /** Heights taken since they were last stored. */
  let changes: HeightChange[] = [];
  let saving = false;
  const flush = () => {
    if (changes.length === 0) return;
    heights = mergeHeights(loadHeights(), changes);
    changes = [];
    save(HEIGHTS_KEY, JSON.stringify(heights));
  };
  const [tabs, setTabs] = ownSignal(loadTabs());
  const [waiting, setWaiting] = ownSignal<Pending>(NOT_PENDING);
  const movePending = (event: PendingEvent) => setWaiting((current) => pendingAfter(current, event));
  const pending = memo(() => pendingKey(waiting()));
  /** Each open in the pane, numbered, so its time lets go only what it opened. */
  let opens = 0;
  const [viewing, view] = ownSignal<DrawnPage | undefined>(undefined);
  deps.listen(window, "storage", (event) => {
    const { key } = event as StorageEvent;
    if (key === HEIGHTS_KEY) heights = mergeHeights(loadHeights(), changes);
    else if (key === TABS_KEY) setTabs(loadTabs());
  });
  // Stored as the page goes (a reload, a window closed) or the plugin stops, rather than lost with the wait.
  deps.listen(window, "pagehide", flush);
  deps.listen(document, "visibilitychange", () => document.visibilityState === "hidden" && flush());
  onCleanup(flush);
  const thread = () => router.matchOf(ThreadRoute)?.params.id;
  return {
    drawn,
    draw: (page) => {
      setDrawn((current) => [...current, page]);
      return () => setDrawn((current) => current.filter((candidate) => candidate !== page));
    },
    known: (key, width) => recallHeight(heights, key, width),
    took: (key, width, height) => {
      const next = rememberHeight(heights, key, width, height);
      if (next === heights) return;
      heights = next;
      changes.push([key, width, height]);
      if (saving) return;
      saving = true;
      deps.after(SAVE_MS, () => {
        saving = false;
        flush();
      });
    },
    viewing,
    view,
    canOpenInPane: () => thread() !== undefined,
    openInPane: (page) => {
      const id = thread();
      if (id === undefined) return;
      const ticket = ++opens;
      movePending({ _tag: "Opened", key: page.key, ticket });
      deps.after(PENDING_MS, () => movePending({ _tag: "TimeUp", ticket }));
      // A thread's address naming a view opens it in that thread's pane, as threads.view keeps it (`ThreadRoute`).
      router.navigate(ThreadRoute, { id, view: PAGE_VIEW }, { replace: true });
    },
    pending,
    tabPage: (tab) => pending() ?? tabs()[tab],
    showInTab: (tab, key = pending()) => {
      if (key === undefined) return;
      movePending({ _tag: "Taken" });
      const next = assignTab(loadTabs(), tab, key);
      save(TABS_KEY, JSON.stringify(next));
      setTabs(next);
    },
  };
}

/**
 * A page full screen, over the app: the dialog part, which closes on Escape (in the page too), its ×, or a click
 * outside. Focus goes into the page; Tab out of its end comes round to the dialog's first stop, and Shift+Tab from that
 * stop goes back into the page, since the dialog part keeps focus among its own stops and a frame's are its page's.
 * Where the browser runs the page in a process of its own (Chromium's full builds, for a sandboxed frame), Tab out of
 * it skips the stops beside the frame (it went to the button that opened the page), so focus leaving the page for
 * anywhere outside the dialog comes back to the dialog's first stop.
 */
export const makePageViewer = (plugin: Pick<WebPluginContext<unknown>, "listen">, HtmlFrame: HtmlFrame) =>
  view<{ readonly page: DrawnPage; readonly onClose: () => void }>("PageViewer", (h, props, model) => {
    const now = latest(model, "props", props);
    const held = owned<{ wrap: HTMLElement | undefined; closing: boolean }>(model, "wrap", () => ({ wrap: undefined, closing: false }));
    /** Closes it: from then on, focus leaving the page is the dialog part giving it back to what opened it. */
    const close = () => {
      held.closing = true;
      now().onClose();
    };
    const dialog = () => held.wrap?.closest<HTMLElement>("[role='dialog']");
    const first = () => dialog()?.querySelector<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])");
    const title = props.page.page.title;
    return Dialog(h, {
      title,
      label: title,
      class: "html-viewer",
      onClose: close,
      children: h.div
        .class("html-viewer-page")
        .onMount(
          // Focus leaving the page for outside the dialog comes back to it, until it closes: then the dialog part gives focus
          // back to what opened it.
          ref<HTMLDivElement>((wrap) => {
            held.wrap = wrap;
            const unlisten = plugin.listen(document, "focusin", (event: FocusEvent) => {
              if (held.closing || !wrap.isConnected) return;
              if (event.relatedTarget === wrap.querySelector("iframe") && event.target instanceof Node && dialog()?.contains(event.target) === false)
                first()?.focus();
            });
            return () => {
              unlisten();
              held.wrap = undefined;
            };
          }),
        )
        .children(
          HtmlFrame(h, { props: { html: props.page.page.html, title, fill: true, onEscape: close } }),
          h.span
            .class("html-viewer-end")
            .attr("tabindex", "0")
            .onMount(
              ref<HTMLSpanElement>((end) => {
                const round = (event: FocusEvent) => {
                  if (event.relatedTarget !== null && event.relatedTarget === first()) held.wrap?.querySelector("iframe")?.focus();
                  else first()?.focus();
                };
                end.addEventListener("focus", round);
                return () => end.removeEventListener("focus", round);
              }),
            ),
        ),
    });
  });

/**
 * A tab of the pane showing a page, filling it, the page scrolling inside. A page just opened in the pane goes to the
 * tab shown. A tab whose page the chat does not draw (another branch's, or the thread still loading), or one opened
 * from the pane's + menu, lists the pages it draws.
 */
export const makePageTab = (pages: Pages, HtmlFrame: HtmlFrame) =>
  view<ThreadViewProps>("PageTab", (h, props, model) => {
    const now = latest(model, "props", props);
    const key = props.tab === undefined ? undefined : pages.tabPage(props.tab);
    const shown = pages.drawn().find((page) => page.key === key);
    // The same page drawn again (the chat drawing it anew) keeps its frame: a new one would load it again.
    const frame = generation(model, "shown", shown, (a, b) => a?.key === b?.key && a?.page.html === b?.page.html);
    const drawn = pages.drawn();
    // Shown at once (`tabPage`), the page just opened becomes the tab's own.
    owned(model, "adopt", () =>
      effect(() => {
        const tab = now().tab;
        if (tab !== undefined && pages.pending() !== undefined) pages.showInTab(tab);
      }),
    );
    return h.div.class("html-page-view").children(
      shown !== undefined
        ? HtmlFrame(h, { key: `frame-${frame}`, props: { html: shown.page.html, title: shown.page.title, fill: true } })
        : h.div.class("html-page-choices").children(
            h.p
              .class("muted small")
              .children(
                key === undefined
                  ? "Show a page from this thread:"
                  : "This page is not in the chat now: it is on another branch, or still loading. Show another:",
              ),
            drawn.length > 0
              ? drawn.map((page) =>
                  h.button
                    .key(page.key)
                    .class("menu-item")
                    .attr("type", "button")
                    .on("click", () => (props.tab !== undefined ? (pages.showInTab(props.tab, page.key), undefined) : undefined))
                    .children(h.span.class("menu-label").children(page.page.title)),
                )
              : h.p.class("muted small").children("The chat shows no pages yet."),
          ),
    );
  });
