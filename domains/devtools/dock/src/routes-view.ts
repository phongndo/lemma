import type { RouterEvent, RouteVerdict } from "@lemma/router";
import { clockTime } from "@lemma/web/format";
import { Chips, clearsOnEscape, FilterField, PLUGIN_PANEL, SelectableTable } from "@lemma/devtools/web";
import { Pages, get, local, set, view } from "@lemma/web";
import type { LiveH, RouterService, SlotsService } from "@lemma/web";
import type { DevtoolsService } from "@lemma/devtools/web";
import { all, Details, Section } from "./parts.ts";
import type { Node } from "./parts.ts";

/* The router's panels' views (see `routePanels`), loaded the first time the devtools draw one of their own panels. */

const VERDICT_CLASS: Readonly<Record<RouteVerdict["outcome"], string>> = {
  shown: "dt-ok",
  unavailable: "dt-warn",
  outranked: "",
  rejected: "dt-err",
  "no-match": "dt-muted",
};

/** Where an event happened, and what it did there. */
const addressOf = (event: RouterEvent): string =>
  event.kind === "matched" ? event.match.href : event.kind === "failed" || event.kind === "issue" ? "" : event.href;
const detailOf = (event: RouterEvent): string => {
  switch (event.kind) {
    case "navigate":
      return `${event.action}${event.held ? ", after a back or forward landed" : ""}`;
    case "blocked":
      return `${event.action} refused by ${event.by}`;
    case "moved":
      return `${event.delta < 0 ? "back" : "forward"} ${Math.abs(event.delta) || "?"}`;
    case "matched":
      return `${event.match.status}${event.match.route === undefined ? "" : ` ${event.match.route}`}${event.match.entry === undefined ? "" : ` · ${event.match.entry}`}`;
    case "failed":
      return `${event.during}: ${event.message}`;
    case "issue":
      return event.message;
  }
};
const KIND_CLASS: Readonly<Record<RouterEvent["kind"], string>> = {
  navigate: "",
  matched: "",
  moved: "",
  blocked: "dt-warn",
  failed: "dt-err",
  issue: "dt-warn",
};

/** A plugin's name: opens it in the devtools' Plugins panel. */
const PluginLink = (h: LiveH, devtools: DevtoolsService, id: string | undefined): Node =>
  id === undefined
    ? h.span.class("dt-muted").children("?")
    : h.button
        .class("dt-link dt-code")
        .on("click", () => (devtools.show(PLUGIN_PANEL, `web:${id}`), undefined))
        .children(id);

/**
 * Every route, and its verdict on the address in the toolbar (the current
 * one until another is typed): which shows it and why the others do not. A
 * route selected opens its details.
 */
export const Routes = view<{ readonly router: RouterService; readonly slots: SlotsService; readonly devtools: DevtoolsService }>(
  "Routes",
  (h, props, model) => {
    const { router, slots, devtools } = props;
    const address = local<string | undefined>(model, "address", undefined);
    const selected = local<string | undefined>(model, "selected", undefined);
    const snapshot = router.inspect();
    const typed = get(address);
    const here = router.location().href;
    const href = (typed ?? here).trim();
    const explained = router.explain(href.startsWith("/") ? href : `/${href}`);
    const verdictOf = (id: string) => explained.verdicts.find((verdict) => verdict.route === id);
    const current = snapshot.routes.find((route) => route.id === (get(selected) ?? explained.route));
    const owner = (entry: string) => slots.owner(Pages, entry);
    const follow = () => set(address, undefined);
    return h.div.class("dt-scope").children(
      h.div
        .class("dt-toolbar")
        .attrs({ role: "toolbar", "aria-label": "Routes toolbar" })
        .children(
          FilterField(h, {
            props: {
              class: "devtools-routes-address",
              label: "Address to explain",
              placeholder: here,
              value: typed ?? here,
              onInput: (value) => set(address, value),
              onKeyDown: clearsOnEscape(
                () => get(address) ?? "",
                () => follow(),
              ),
              children: h.span("Address"),
            },
          }),
          h.span.key("sep").class("dt-sep"),
          h.span
            .key("status")
            .children(
              h.span.class(explained.status === "matched" ? "dt-ok" : "dt-warn").children(explained.status),
              explained.route ? h.span.class("dt-muted").children(` · ${explained.route}`) : null,
            ),
          typed === undefined
            ? null
            : [
                h.span.key("follow-sep").class("dt-sep"),
                h.button
                  .key("follow")
                  .class("dt-chip")
                  .on("click", () => (follow(), undefined))
                  .children("Follow the page"),
              ],
        ),
      ...snapshot.issues.map((issue, index) => h.div.key(`issue-${index}`).class("dt-banner").children(issue.message)),
      h.div
        .key("split")
        .class("dt-split")
        .children(
          h.div
            .class("dt-main")
            .attr("tabindex", "-1")
            .children(
              SelectableTable(h, {
                props: {
                  label: "Routes",
                  columns: [{ title: "Path" }, { title: "Route" }, { title: "Verdict" }, { title: "Shown by" }, { title: "Plugin" }],
                  rows: snapshot.routes,
                  key: (route) => route.id,
                  selected: current?.id,
                  onSelect: (key) => set(selected, key),
                  children: (h, route) => [
                    h.td.class("dt-code").children(route.path),
                    h.td(route.id),
                    h.td.class(VERDICT_CLASS[verdictOf(route.id)?.outcome ?? "no-match"]).children(verdictOf(route.id)?.outcome ?? ""),
                    h.td.class("dt-code").children(route.entries[0] ?? h.span.class("dt-warn").children("nothing: its plugin is off")),
                    h.td(route.entries[0] ? PluginLink(h, devtools, owner(route.entries[0])) : null),
                  ],
                },
              }),
            ),
          current === undefined
            ? null
            : Details(h, {
                label: "Route details",
                title: [h.strong(current.id), h.span.class("dt-muted dt-code").children(current.path)],
                children: [
                  h.dl
                    .class("dt-facts")
                    .children(
                      h.dt("Verdict"),
                      h.dd.class(VERDICT_CLASS[verdictOf(current.id)?.outcome ?? "no-match"]).children(verdictOf(current.id)?.outcome),
                      h.dt("Why"),
                      h.dd(verdictOf(current.id)?.detail),
                      h.dt("For"),
                      h.dd(explained.href),
                      h.dt("Known"),
                      h.dd(current.known ? "yes: it matches while nothing shows it" : "no"),
                    ),
                  Section(h, {
                    title: "Registered",
                    aside: "first shows; the rest are overridden",
                    children:
                      current.entries.length > 0
                        ? h.table.class("dt-table").children(
                            h.tbody(
                              current.entries.map((entry, index) =>
                                h.tr
                                  .key(entry)
                                  .attr("data-row", "")
                                  .children(
                                    h.td.class("dt-code").children(entry),
                                    h.td(PluginLink(h, devtools, owner(entry))),
                                    h.td.class("dt-muted").children(index === 0 ? "shown" : "overridden"),
                                  ),
                              ),
                            ),
                          )
                        : h.p.class("dt-muted").children("Nothing: it shows as unavailable."),
                  }),
                ],
              }),
        ),
      h.div
        .key("status")
        .class("dt-status")
        .attr("role", "status")
        .children(
          h.span(`${snapshot.routes.length} routes`),
          h.span(`${snapshot.issues.length} conflicts`),
          h.span(`Blockers: ${snapshot.blockers.join(", ") || "none"}`),
          h.span(`Keeps ${snapshot.retain.map((key) => `?${key}`).join(" ") || "nothing"}`),
        ),
    );
  },
);

const KINDS = [
  { id: "all", label: "All" },
  { id: "navigate", label: "Navigations" },
  { id: "matched", label: "Matches" },
  { id: "moved", label: "Back & forward" },
  { id: "blocked", label: "Blocked" },
  { id: "failed", label: "Failed" },
] as const;

/** The router's journal, newest first; an event selected opens it, and otherwise the current history entry. */
export const Navigation = view<{ readonly router: RouterService }>("Navigation", (h, props, model) => {
  const { router } = props;
  const query = local(model, "query", "");
  const kind = local<(typeof KINDS)[number]["id"]>(model, "kind", "all");
  const selected = local<string | undefined>(model, "selected", undefined);
  const words = get(query).trim().toLowerCase();
  const journal = router.journal();
  const events = [...journal]
    .reverse()
    .filter((event) => get(kind) === "all" || event.kind === get(kind))
    .filter((event) => words === "" || `${event.kind} ${addressOf(event)} ${detailOf(event)}`.toLowerCase().includes(words));
  const chosen = journal.find((event) => String(event.seq) === get(selected));
  const here = router.location();
  /** What is kept with this entry; a value set back to nothing (`undefined`) is not kept. */
  const kept = Object.entries(router.entryStates()[here.key] ?? {}).filter(([, value]) => value !== undefined);
  const state = kept.length === 0 ? undefined : Object.fromEntries(kept);
  return h.div.class("dt-scope").children(
    h.div
      .class("dt-toolbar")
      .attrs({ role: "toolbar", "aria-label": "Navigation toolbar" })
      .children(
        all(
          FilterField(h, { props: { label: "Filter the journal", placeholder: "Filter", value: get(query), onInput: (value) => set(query, value) } }),
          h.span.class("dt-sep"),
          Chips(h, { props: { options: KINDS, value: get(kind), onChange: (value) => set(kind, value) } }),
        ),
      ),
    h.div.class("dt-split").children(
      h.div
        .class("dt-main")
        .attr("tabindex", "-1")
        .children(
          SelectableTable(h, {
            props: {
              label: "Router journal",
              columns: [
                { title: "Time", class: "devtools-journal-time" },
                { title: "At", class: "devtools-journal-at dt-num" },
                { title: "Event", class: "devtools-journal-event" },
                { title: "Address" },
                { title: "Details" },
              ],
              rows: events,
              key: (event) => String(event.seq),
              selected: get(selected),
              onSelect: (key) => set(selected, key),
              onClear: () => set(selected, undefined),
              empty: "Nothing yet",
              children: (h, event) => [
                h.td.class("dt-code dt-muted").children(clockTime(event.at)),
                h.td.class("dt-num dt-muted").children(String(event.index)),
                h.td.class(KIND_CLASS[event.kind]).children(event.kind),
                h.td.class("dt-code").children(addressOf(event)),
                h.td(detailOf(event)),
              ],
            },
          }),
        ),
      chosen === undefined
        ? Details(h, {
            label: "Navigation details",
            title: h.strong("This history entry"),
            children: [
              h.dl.class("dt-facts").children(h.dt("Address"), h.dd(here.href), h.dt("Position"), h.dd(String(here.index)), h.dt("Key"), h.dd(here.key)),
              Section(h, {
                title: "Kept with it",
                aside: "back or forward finds it again",
                children:
                  state === undefined ? h.p.class("dt-muted").children("Nothing.") : h.pre.class("dt-pre").children(JSON.stringify(state, undefined, 2)),
              }),
            ],
          })
        : Details(h, {
            label: "Navigation details",
            title: [
              h.strong.class(KIND_CLASS[chosen.kind]).children(chosen.kind),
              h.span.class("dt-muted").children(`#${chosen.seq} · ${clockTime(chosen.at)}`),
            ],
            children: h.pre.class("dt-pre").children(JSON.stringify(chosen, undefined, 2)),
          }),
    ),
    h.div
      .class("dt-status")
      .attr("role", "status")
      .children(h.span.class("dt-code").children(here.href), h.span(`position ${here.index}`), h.span(`${events.length} / ${journal.length} events`)),
  );
});
