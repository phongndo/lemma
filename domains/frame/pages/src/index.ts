import { RouteOutlet } from "@lemma/router-ui";
import type { RouteFailure } from "@lemma/router-ui";
import { Actions } from "@lemma/actions";
import { inDesktop, MainRegion } from "@lemma/frame";
import { NewThreadRoute } from "@lemma/sessions";
import { SectionIds, SettingsRoute } from "@lemma/settings";
import { Notify, Pages, Router, Slots, WebPlugins, defineWebPlugin, memo, ref, untrack, view } from "@lemma/web";
import type { LiveH, Page, SlotItem } from "@lemma/web";
import { isMac } from "@lemma/web/keys";
import { errorMessage } from "@lemma/contracts";
import { ahead, see } from "./history.ts";
import type { Seen } from "./history.ts";
import styles from "./pages.css?inline";

/**
 * The main region shows the page the address names: the `Pages` item for its
 * route. A route whose page's plugin is off says so, and the page returns
 * with the plugin, at the same address; an address no route names says that.
 * Pages that share a component share its instance across their routes. A page
 * that throws fails alone: the rest of the app stays, the failure names its
 * plugin, and it is tried again on retry or the next navigation. Its actions go
 * back and forward through the addresses.
 */
export default defineWebPlugin({
  id: "frame.pages",
  styles,
  requires: { router: Router, slots: Slots, notify: Notify, plugins: WebPlugins },
  setup: ({ router, slots, notify, plugins }) => {
    const Failed = view<{ readonly failure: RouteFailure<SlotItem<Page>> }>("PageFailed", (h, props) => {
      const owner = slots.owner(Pages, props.failure.entry.id);
      const message = errorMessage(props.failure.error);
      return (
        h.main
          .class("page-missing")
          // Told once, as the failure first shows.
          .onMount(
            ref(() => {
              notify.toast({ level: "error", ...(owner === undefined ? {} : { source: owner }), message: `This page failed: ${message}` });
            }),
          )
          .children(
            h.div.class("page-missing-body").children(
              h.h1("This page failed"),
              h.p.class("muted").children(owner === undefined ? "The page" : `The page from the “${owner}” plugin`, " threw an error: ", h.code(message)),
              h.p(
                h.button
                  .class("button small")
                  .on("click", () => (props.failure.retry(), undefined))
                  .children("Try again"),
                " ",
                h.a
                  .class("button small")
                  .attr("href", router.href(SettingsRoute, { section: SectionIds.plugins }, owner === undefined ? {} : { plugin: owner, kind: "web" }))
                  .children("Plugins"),
              ),
            ),
          )
      );
    });
    /** A page that is not there, with the way on: a new thread, or the Plugins page (at `pluginId`, when one is named). */
    const missing = (h: LiveH, title: string, detail: string, pluginId?: string) =>
      h.main.class("page-missing").children(
        h.div.class("page-missing-body").children(
          h.h1(title),
          h.p.class("muted").children(detail),
          h.p(
            h.a.class("button small").attr("href", router.href(NewThreadRoute, {})).children("New thread"),
            " ",
            h.a
              .class("button small")
              .attr("href", router.href(SettingsRoute, { section: SectionIds.plugins }, pluginId === undefined ? {} : { plugin: pluginId, kind: "web" }))
              .children("Plugins"),
          ),
        ),
      );
    const Outlet = view("PagesOutlet", (h) =>
      RouteOutlet(h, {
        props: {
          match: router.match,
          failed: (h, failure) => Failed(h, { props: { failure: failure as RouteFailure<SlotItem<Page>> } }),
          unavailable: (h, match) => {
            // A route a known plugin declares names its plugin, though that plugin is off or failed.
            const owner = plugins.routes().find((declared) => declared.route.id === match.route.id)?.pluginId;
            return missing(
              h,
              "This page is off",
              owner === undefined
                ? `Nothing shows “${match.route.id}” pages right now: the plugin that does is off or failed. It returns here when the plugin is back on.`
                : `The “${owner}” plugin shows these pages, and it is off or failed. The page returns here when the plugin is back on.`,
              owner,
            );
          },
          unmatched: (h, match) => missing(h, "No page here", `Nothing in the app lives at ${match.location.pathname}.`),
        },
      }),
    );
    slots.add(MainRegion, { id: "pages", phase: "default", component: Outlet });
    // Keys for the desktop app, which has no back button: its browser view's (`apps/desktop/src/browser.ts`). In a
    // browser they stay the browser's own. Back stops at the first address the app showed, where the browser's would
    // leave the app.
    // Whether the router's last move was a push, from its journal, which it writes before the location it lands on.
    const pushed = () => {
      const journal = untrack(router.journal);
      for (let at = journal.length - 1; at >= 0; at--) {
        const event = journal[at]!;
        if (event.kind === "navigate") return event.action === "push";
        if (event.kind === "moved") return false;
      }
      return false;
    };
    let seen: Seen | undefined;
    const history = memo(() => (seen = see(seen, router.location().index, pushed())));
    slots.add(Actions, {
      id: "pages.back",
      order: 30,
      title: "Go back",
      category: "View",
      keywords: ["history", "previous"],
      ...(inDesktop ? { keys: isMac ? "mod+[" : "alt+arrowleft" } : {}),
      whileTyping: true,
      when: () => router.location().index > 0,
      run: () => router.back(),
    });
    slots.add(Actions, {
      id: "pages.forward",
      order: 31,
      title: "Go forward",
      category: "View",
      keywords: ["history", "next"],
      ...(inDesktop ? { keys: isMac ? "mod+]" : "alt+arrowright" } : {}),
      whileTyping: true,
      when: () => ahead(history()),
      run: () => router.go(1),
    });
  },
});
