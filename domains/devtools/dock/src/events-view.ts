import { get, local, owned, peek, ref, set, view } from "@lemma/web";
import type { Accessor, ClientService, RouterService } from "@lemma/web";
import { ThreadRoute } from "@lemma/sessions";
import { clockTime } from "@lemma/web/format";
import { createStickToBottom } from "@lemma/web/scroll";
import { FilterField, SelectableTable } from "@lemma/devtools/web";
import { HOST_EVENTS, category, describe, sessionOf, streamOf, typeOf } from "./events.ts";
import type { Line } from "./events.ts";
import { Details } from "./parts.ts";

/* The Host events panel's view (see `hostEventsPanel`), loaded the first time the devtools draw one of their own panels. */

const gap = (ms: number) => (ms < 1000 ? `+${ms}ms` : ms < 60_000 ? `+${(ms / 1000).toFixed(1)}s` : `+${Math.round(ms / 60_000)}m`);
const size = (bytes: number) => (bytes < 1024 ? `${bytes}B` : `${(bytes / 1024).toFixed(1)}K`);

/**
 * What this page hears from the host, as a log: the host's own events
 * (`Host.Events`), the domains' streams while the devtools are open (their
 * changes, and the agent's activity), and changes in the connection carrying
 * them. One row per element with its time, the gap since the one before, its
 * stream and type, session, and size. Follows the tail while scrolled to the
 * bottom (`createStickToBottom`); a row selected opens its raw JSON, and a session its thread's
 * trajectory.
 */
export const EventLog = view<{
  readonly client: ClientService;
  readonly router: RouterService;
  readonly lines: Accessor<readonly Line[]>;
  readonly clear: () => void;
}>("EventLog", (h, props, model) => {
  const query = local(model, "query", "");
  const deltas = local(model, "deltas", false);
  const paused = local<readonly Line[] | undefined>(model, "paused", undefined);
  const selected = local<string | undefined>(model, "selected", undefined);
  /** The log's scroller, which follows the tail; what it draws is kept in view while it does. */
  const follow = owned(model, "follow", () => {
    let scroller: HTMLDivElement | undefined;
    const stick = createStickToBottom(() => scroller);
    // A change is drawn after it is made, so the tail is kept in view once the rows it changed are in the scroller.
    const attach = (element: HTMLDivElement) => {
      scroller = element;
      const observer = new MutationObserver(() => stick.keep());
      observer.observe(element, { childList: true, subtree: true, characterData: true });
      // Placed with its rows drawn: to the end, as the log opens following it.
      stick.keep();
      return () => {
        observer.disconnect();
        scroller = undefined;
      };
    };
    // The rate is worked out again only when the lines change, not on every draw.
    let rated: { readonly lines: readonly Line[]; readonly rate: number } | undefined;
    const rate = (lines: readonly Line[]) => {
      if (rated?.lines !== lines) {
        const since = Date.now() - 10_000;
        rated = { lines, rate: lines.filter((line) => line.at >= since).length / 10 };
      }
      return rated.rate;
    };
    return { stick, attach, rate };
  });
  const { stick } = follow;

  const lines = props.lines();
  const source = get(paused) ?? lines;
  const words = get(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
  const showDeltas = get(deltas);
  const shown = source.filter((line) => {
    // Streamed output (model deltas, tool output) is hidden until asked for.
    if (!showDeltas && category(line) === "delta") return false;
    if (words.length === 0) return true;
    const text = `${streamOf(line)} ${typeOf(line)} ${sessionOf(line) ?? ""} ${describe(line)}`.toLowerCase();
    return words.every((word) => (word.startsWith("-") && word.length > 1 ? !text.includes(word.slice(1)) : text.includes(word)));
  });
  const chosen = source.find((line) => String(line.seq) === get(selected));
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc`;
  const status = props.client.status();
  const state = status.state;
  const held = get(paused);
  const select = (key: string | undefined) => set(selected, key);

  return h.div
    .class("dt-scope log-view")
    .attr("aria-label", "Host events")
    .children(
      h.div
        .class("dt-toolbar")
        .attrs({ role: "toolbar", "aria-label": "Host events toolbar" })
        .children(
          FilterField(h, {
            props: {
              label: "Filter events",
              placeholder: "Filter: stream, type, session, or text; -word excludes",
              value: get(query),
              onInput: (value) => set(query, value),
            },
          }),
          h.span.key("sep").class("dt-sep"),
          h.button
            .key("deltas")
            .class("dt-chip")
            .attr("aria-pressed", String(showDeltas))
            .on("click", () => (set(deltas, !peek(deltas)), undefined))
            .children("Deltas"),
          h.button
            .key("pause")
            .class("dt-chip")
            .attr("aria-pressed", String(held !== undefined))
            .on("click", () => (set(paused, peek(paused) === undefined ? props.lines() : undefined), undefined))
            .children(held === undefined ? "Pause" : `Paused · ${lines.length - held.length} new`),
          h.button
            .key("clear")
            .class("dt-chip")
            .on("click", () => {
              props.clear();
              select(undefined);
              if (peek(paused) !== undefined) set(paused, []);
              return undefined;
            })
            .children("Clear"),
          stick.stuck()
            ? null
            : [
                h.span.key("follow-sep").class("dt-sep"),
                h.button
                  .key("follow")
                  .class("dt-chip")
                  .on("click", () => (stick.follow(), undefined))
                  .children("↓ Follow"),
              ],
        ),
      h.div.class("dt-split").children(
        h.div
          .class("dt-main")
          .attrs({ tabindex: "-1", role: "log", "aria-live": "off" })
          .on("scroll", () => (stick.onScroll(), undefined))
          .onMount(ref(follow.attach))
          .children(
            SelectableTable(h, {
              props: {
                label: "Events",
                class: "log-table",
                columns: [
                  { title: "Time", class: "devtools-log-time" },
                  { title: "Gap", class: "devtools-log-gap dt-num" },
                  { title: "Stream", class: "devtools-log-stream" },
                  { title: "Type", class: "devtools-log-stream" },
                  { title: "Session", class: "devtools-log-session" },
                  { title: "Size", class: "devtools-log-size dt-num" },
                  { title: "Message" },
                ],
                rows: shown,
                key: (line) => String(line.seq),
                selected: get(selected),
                onSelect: select,
                onClear: () => select(undefined),
                empty: lines.length === 0 ? "Waiting for events…" : "No events match",
                children: (h, line, index) => {
                  const before = shown[index() - 1];
                  const session = sessionOf(line);
                  return [
                    h.td.class("dt-code dt-muted").children(clockTime(line.at)),
                    h.td.class("dt-code dt-muted dt-num").children(before === undefined ? "" : gap(line.at - before.at)),
                    h.td.class("dt-code dt-muted").children(streamOf(line)),
                    h.td.class(`dt-code log-type is-${category(line)}`).children(typeOf(line)),
                    h.td
                      .class("dt-code")
                      .children(
                        session === undefined
                          ? h.span.class("dt-muted").children("·")
                          : h.a
                              .attrs({ href: props.router.href(ThreadRoute, { id: session, view: "trajectory" }), "data-tip": "Open its trajectory" })
                              .children(session),
                      ),
                    h.td.class("dt-code dt-muted dt-num").children(line.kind === "event" ? size(line.bytes) : ""),
                    h.td.class("dt-code").children(describe(line)),
                  ];
                },
              },
            }),
          ),
        chosen === undefined
          ? null
          : Details(h, {
              label: "Event details",
              title: [
                h.strong.class(`dt-code log-type is-${category(chosen)}`).children(typeOf(chosen)),
                h.span.class("dt-muted dt-code").children(streamOf(chosen)),
                h.span.class("dt-muted").children(clockTime(chosen.at)),
              ],
              onClose: () => select(undefined),
              children: h.pre
                .class("dt-pre")
                .children(JSON.stringify(chosen.kind === "event" ? chosen.event : chosen.kind === "end" ? { error: chosen.error } : chosen.status, null, 2)),
            }),
      ),
      h.div
        .class("dt-status")
        .attr("role", "status")
        .children(
          h.span(
            h.span.class(`dt-dot ${state === "connected" ? "dt-ok" : state === "closed" ? "dt-err" : "dt-warn"}`),
            `${HOST_EVENTS} · ${state} · gen ${status.generation}`,
          ),
          h.span.class("dt-code").children(url),
          h.span(`${shown.length} / ${lines.length}`),
          h.span(`${follow.rate(lines).toFixed(1)}/s`),
        ),
    );
});
