import { Effect, Schema } from "effect";
import { Pane, Views } from "@lemma/threads";
import type { ThreadViewProps } from "@lemma/threads";
import { Actions, keysFor, overridesFrom } from "@lemma/actions";
import { Layers } from "@lemma/frame";
import {
  batch,
  defineWebPlugin,
  effect,
  get,
  latest,
  local,
  Notify,
  onUnmount,
  owned,
  peek,
  ref,
  set,
  ownSignal,
  Slots,
  untrack,
  view,
  watch,
  WebPlugins,
} from "@lemma/web";
import { ArrowLeftIcon, CodeIcon, ExternalIcon, RefreshIcon, XIcon, iconView } from "@lemma/look";
import { SEARCH, addressOf, hostOf } from "./address.ts";
import { SHOWING, barAfter, barText } from "./bar.ts";
import type { Bar, BarEvent } from "./bar.ts";
import { takenFromPages } from "./keys.ts";
import { PageLayer, bridge, createPages } from "./pages.ts";
import type { Page, Pages } from "./pages.ts";
import { addSettings } from "./settings.ts";
import styles from "./browser.css?inline";

const BrowserConfig = Schema.Struct({
  search: Schema.String.pipe(Schema.withDecodingDefaultType(Effect.sync(() => SEARCH))).annotate({
    title: "Search",
    description: "Where the address bar sends what is not an address: `%s` is what was typed (DuckDuckGo's by default).",
  }),
});

/** The page of the browser when it is a thread's first view, filling the page rather than in a tab. */
const MAIN = "browser";

interface BrowserTabProps {
  readonly tab: string | undefined;
  readonly pages: Pages;
  readonly search: () => string;
  readonly fresh: (tab: string) => boolean;
  /** Holds its address bar as the one ⌘L goes to, until the returned function lets go of it. */
  readonly bar: (input: HTMLInputElement) => () => void;
}

/**
 * A tab's page: its toolbar, and the place the page shows in (drawn over it, from the app's top). While drawn, its
 * address bar is the one ⌘L goes to (`bar`).
 */
const BrowserTab = view<BrowserTabProps>("BrowserTab", (h, props, model) => {
  const now = latest(model, "props", props);
  const page: Page = owned(model, "page", () => props.pages.pageFor(props.tab ?? MAIN));
  /** The address bar: what is typed over the page's address, until it is sent, Escape, or the page goes elsewhere (`Bar`). */
  const bar = local<Bar>(model, "bar", SHOWING);
  const moveBar = (event: BarEvent) => set(bar, barAfter(peek(bar), event));
  owned(model, "bar", () => watch(page.url, (url) => moveBar({ _tag: "UrlChanged", url }), { defer: true }));
  const place = local<HTMLElement | undefined>(model, "place", undefined);
  const bag = owned(model, "bag", () => ({ input: undefined as HTMLInputElement | undefined }));
  // The page shows in its place unless there is nothing to show yet, or it failed and says why instead.
  owned(model, "place", () => effect(() => page.setPlace(page.url() !== undefined && page.failure() === undefined ? get(place) : undefined)));
  onUnmount(model, "place", () => page.setPlace(undefined));
  const go = (text: string) => {
    const next = addressOf(text, now().search());
    if (next === undefined) return;
    moveBar({ _tag: "Sent" });
    bag.input?.blur();
    page.go(next);
  };
  const url = page.url();
  const failure = page.failure();
  return h.div.class("browser-view").children(
    h.form
      .class("browser-bar")
      .on("submit", () => (go(bag.input?.value ?? ""), undefined))
      .children(
        ...(page.full
          ? [
              h.button
                .class("icon-button")
                .attrs({ type: "button", "aria-label": "Back", "data-tip": "Back" })
                .prop("disabled", !page.canGoBack())
                .on("click", () => (page.back(), undefined))
                .children(ArrowLeftIcon(h)),
              h.button
                .class("icon-button browser-forward")
                .attrs({ type: "button", "aria-label": "Forward", "data-tip": "Forward" })
                .prop("disabled", !page.canGoForward())
                .on("click", () => (page.forward(), undefined))
                .children(ArrowLeftIcon(h)),
            ]
          : []),
        page.loading() && page.full
          ? h.button
              .key("stop")
              .class("icon-button")
              .attrs({ type: "button", "aria-label": "Stop loading", "data-tip": "Stop" })
              .on("click", () => (page.stop(), undefined))
              .children(XIcon(h))
          : h.button
              .key("reload")
              .class("icon-button")
              .attrs({ type: "button", "aria-label": "Reload page", "data-tip": "Reload" })
              .prop("disabled", url === undefined)
              .on("click", () => (page.reload(), undefined))
              .children(RefreshIcon(h)),
        h.input
          .key("address")
          .class("browser-address")
          .attrs({ placeholder: "Search or type an address", "aria-label": "Address", spellcheck: "false", autocomplete: "off" })
          .prop("value", barText(get(bar), url))
          .on("input", ({ value }) => (moveBar({ _tag: "Typed", draft: value, url: page.url() }), undefined))
          .onMount(
            ref<HTMLInputElement>((input) => {
              bag.input = input;
              const focus = () => input.select();
              const keydown = (event: KeyboardEvent) => {
                if (event.key !== "Escape") return;
                // Back to the page's address, and out of the field.
                event.preventDefault();
                event.stopPropagation();
                moveBar({ _tag: "Cancelled" });
                input.value = page.url() ?? "";
                input.blur();
              };
              input.addEventListener("focus", focus);
              input.addEventListener("keydown", keydown);
              const unhold = now().bar(input);
              // A tab just opened takes the keys in its address bar, as a browser's does; one shown again (another
              // thread's, after a reload) leaves focus where it is.
              if (page.url() === undefined && now().fresh(page.tab)) input.focus();
              return () => {
                input.removeEventListener("focus", focus);
                input.removeEventListener("keydown", keydown);
                unhold();
                bag.input = undefined;
              };
            }),
          ),
        page.full
          ? h.button
              .key("devtools")
              .class("icon-button")
              .attrs({ type: "button", "aria-label": "DevTools", "data-tip": "DevTools", "aria-pressed": String(page.devtools()) })
              .prop("disabled", url === undefined)
              .on("click", () => (page.toggleDevtools(), undefined))
              .children(CodeIcon(h))
          : null,
        url
          ? h.a
              .key("open")
              .class("icon-button")
              .attrs({ href: url, target: "_blank", rel: "noreferrer", "aria-label": "Open in your browser", "data-tip": "Open in your browser" })
              .children(ExternalIcon(h))
          : null,
      ),
    h.div.class("browser-progress", page.loading() && "loading"),
    h.div
      .class("browser-place")
      .onMount(
        ref<HTMLElement>((element) => {
          set(place, element);
          return () => set(place, undefined);
        }),
      )
      .children(
        failure
          ? h.div
              .key("failure")
              .class("browser-note")
              .children(
                h.h2("This page could not load"),
                h.p.class("muted").children(h.span.class("browser-note-url").children(failure.url), failure.description),
                h.button
                  .class("button")
                  .attr("type", "button")
                  .on("click", () => (page.reload(), undefined))
                  .children("Reload"),
              )
          : null,
        url === undefined
          ? h.div
              .key("empty")
              .class("browser-note muted")
              .children(
                page.full
                  ? "Type an address above, or what to search for: a page shows here in Chromium, its DevTools a click away."
                  : "Type an address above: a dev server on this machine shows here, beside the conversation. In the desktop app, any page does, in Chromium.",
              )
          : null,
      ),
  );
});

/**
 * A browser as a view of the thread, so pages sit in its inspection pane beside the conversation: the dev server the
 * agent is building, most often. In the desktop app a page is Chromium's (a `<webview>`), with back and forward, its
 * title for its tab's name, DevTools in their own window (the button, ⌘⌥I, or Inspect on its menu), and links that open
 * a new tab opening one in the pane; while it has focus the app's own shortcuts still work, and ⌘L goes to the address
 * bar, as in a browser. Elsewhere it is a frame, which only a page that lets itself be framed fills, and ⌘L stays the
 * browser's. Each tab keeps its page loaded until the tab closes, and where it was across reloads.
 */
export default defineWebPlugin({
  id: "threads.browser",
  styles,
  config: BrowserConfig,
  requires: { slots: Slots, pane: Pane, webPlugins: WebPlugins, notify: Notify },
  setup: ({ slots, pane, webPlugins, notify }, plugin) => {
    const pages = createPages();
    const search = () => plugin.config.search;
    /** The address bar of the browser shown, while one is. */
    const [bar, setBar] = ownSignal<HTMLInputElement | undefined>(undefined);
    const holdBar = (input: HTMLInputElement) => {
      setBar(input);
      return () => {
        if (untrack(bar) === input) setBar(undefined);
      };
    };
    addSettings(slots, webPlugins, notify, plugin.id, search);
    // A page lives as long as its tab.
    effect(() => pages.keepOnly(new Set([MAIN, ...pane.tabs().map((tab) => tab.id)])));
    // The tabs there were when it started: any other is one just opened, whose address bar takes focus once.
    const known = new Set(untrack(pane.tabs).map((tab) => tab.id));
    const fresh = (tab: string) => {
      if (known.has(tab)) return false;
      known.add(tab);
      return true;
    };
    slots.add(Views, {
      id: "browser",
      order: 20,
      title: "Browser",
      icon: iconView("laptop"),
      letter: "b",
      label: (tab) => {
        // A tab not shown since the app started is named for where its page was.
        const page = pages.get(tab);
        return page === undefined ? hostOf(pages.savedUrl(tab)) : (page.title() ?? hostOf(page.url()));
      },
      component: view<ThreadViewProps>("Browser", (h, props) =>
        BrowserTab(h, { key: props.tab ?? MAIN, props: { tab: props.tab, pages, search, fresh, bar: holdBar } }),
      ),
    });
    slots.add(Layers, {
      id: "browser.pages",
      // Under every overlay: the pages draw over the pane they show in, and the app's menus and dialogs over them.
      order: 0,
      component: view("BrowserPages", (h) => PageLayer(h, { pages, listen: (target, type, listener) => plugin.listen(target, type, listener) })),
    });
    if (bridge === undefined) return;
    const desktop = bridge;
    // ⌘L, as in a browser: in the desktop app only, as a browser keeps it for its own address bar.
    slots.add(Actions, {
      id: "browser.address",
      order: 12,
      title: "Go to the address bar",
      detail: "Of the browser shown in the inspection pane",
      category: "Browser",
      keywords: ["url", "location"],
      icon: iconView("laptop"),
      keys: "mod+l",
      whileTyping: true,
      inPages: true,
      when: () => bar() !== undefined,
      run: () => {
        bar()?.focus();
        bar()?.select();
      },
    });
    // While a page has focus its keys are its own, but for the app's that a browser keeps for itself (`inPages`): only
    // those held with a modifier, or a function key, so a binding rebound to a plain key (`n`) still types in the page.
    effect(() => {
      const overrides = overridesFrom(webPlugins.list());
      const bindings = slots
        .list(Actions)
        .flatMap((action) => (action.inPages === true ? keysFor(action.id, action.keys, overrides) : []))
        .filter(takenFromPages);
      desktop.forwardKeys([...new Set(bindings)]);
    });
    // A link that opens a new tab opens one in the pane, beside the page's.
    plugin.onCleanup(
      desktop.onOpen((contents, url, background) => {
        const source = pages.byContents(contents);
        if (source === undefined) return;
        // Its page is made, at the link, before the tab draws one of its own.
        batch(() => {
          const owner = pane.tabs().find((tab) => tab.id === source.tab)?.thread;
          const tab = pane.open("browser", { background, ...(owner === undefined ? {} : { thread: owner }) });
          if (tab !== undefined) pages.pageFor(tab, url);
        });
      }),
    );
  },
});
