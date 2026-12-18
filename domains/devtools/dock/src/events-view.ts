import { get, local, memo, owned, peek, ref, set, view } from "@lemma/web";
import type { Accessor, ClientService, LiveH, RouterService, State } from "@lemma/web";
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

/** Whether the log shows what it hears, or holds the lines it had and counts what has come since. */
type Hold = { readonly _tag: "Following" } | { readonly _tag: "Paused"; readonly lines: readonly Line[]; readonly heard: number };
const FOLLOWING: Hold = { _tag: "Following" };

/** The log paused now: holding `lines`, and counting what is heard after `heard` lines. */
const paused = (lines: readonly Line[], heard: number): Hold => ({ _tag: "Paused", lines, heard });

/** How many lines came while the log was paused: by the count heard, so a line the log dropped still counts. */
const heardSince = (hold: Hold, heard: number): number => (hold._tag === "Paused" ? heard - hold.heard : 0);

/** A line shown, and the gap since the line shown before it. */
interface Row {
  readonly line: Line;
  readonly gap: string;
}
const rowKey = (row: Row) => String(row.line.seq);
/** Whether two lists hold the same rows in the same order. */
const sameRows = (a: readonly Row[], b: readonly Row[]) => a.length === b.length && a.every((row, index) => row === b[index]);

/** Lines heard a second ago or less, per second, over the last ten seconds. */
const rateOf = (lines: readonly Line[]) => {
  const since = Date.now() - 10_000;
  let count = 0;
  for (let index = lines.length - 1; index >= 0 && lines[index]!.at >= since; index--) count++;
  return count / 10;
};

/** The pause chip: while paused, how many lines have come since. Its own view, so only it draws again as they come. */
const PauseChip = view<{ readonly hold: State<Hold>; readonly lines: Accessor<readonly Line[]>; readonly heard: Accessor<number> }>(
  "EventLogPause",
  (h, props) => {
    const hold = get(props.hold);
    return h.button
      .class("dt-chip")
      .attr("aria-pressed", String(hold._tag === "Paused"))
      .on("click", () => (set(props.hold, peek(props.hold)._tag === "Paused" ? FOLLOWING : paused(props.lines(), props.heard())), undefined))
      .children(hold._tag === "Paused" ? `Paused · ${heardSince(hold, props.heard())} new` : "Pause");
  },
);

/** The log's status line: the connection, and how many lines it shows of those it has. Its own view, so only it draws again as lines come. */
const LogStatus = view<{ readonly client: ClientService; readonly lines: Accessor<readonly Line[]>; readonly shown: Accessor<readonly Row[]> }>(
  "EventLogStatus",
  (h, props) => {
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc`;
    const status = props.client.status();
    const state = status.state;
    const lines = props.lines();
    return h.div
      .class("dt-status")
      .attr("role", "status")
      .children(
        h.span(
          h.span.class(`dt-dot ${state === "connected" ? "dt-ok" : state === "closed" ? "dt-err" : "dt-warn"}`),
          `${HOST_EVENTS} · ${state} · gen ${status.generation}`,
        ),
        h.span.class("dt-code").children(url),
        h.span(`${props.shown().length} / ${lines.length}`),
        h.span(`${rateOf(lines).toFixed(1)}/s`),
      );
  },
);

/**
 * What this page hears from the host, as a log: the host's own events
 * (`Host.Events`), the domains' streams while the devtools are open (their
 * changes, and the agent's activity), and changes in the connection carrying
 * them. One row per element with its time, the gap since the one before, its
 * stream and type, session, and size. Follows the tail while scrolled to the
 * bottom (`createStickToBottom`); a row selected opens its raw JSON, and a session its thread's
 * trajectory. A line that leaves the rows shown as they were (a delta hidden, any line while paused) draws no row
 * again, and a row whose line and gap stay the same keeps what it drew.
 */
export const EventLog = view<{
  readonly client: ClientService;
  readonly router: RouterService;
  readonly lines: Accessor<readonly Line[]>;
  /** How many lines the log has heard, those it dropped or cleared included. */
  readonly heard: Accessor<number>;
  readonly clear: () => void;
}>("EventLog", (h, props, model) => {
  const query = local(model, "query", "");
  const deltas = local(model, "deltas", false);
  const hold = local<Hold>(model, "hold", FOLLOWING);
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
    return { stick, attach };
  });
  const { stick } = follow;
  /** The rows the filter picks, worked out when what they come from changes, not on every draw. */
  const log = owned(model, "rows", () => {
    const { lines, router } = props;
    // A line's text to match, worked out once for it.
    const texts = new WeakMap<Line, string>();
    const textOf = (line: Line) => {
      let text = texts.get(line);
      if (text === undefined) texts.set(line, (text = `${streamOf(line)} ${typeOf(line)} ${sessionOf(line) ?? ""} ${describe(line)}`.toLowerCase()));
      return text;
    };
    // A line's row, kept while the line shown before it stays the same, so the table keeps what it drew for it.
    const made = new WeakMap<Line, { readonly before: Line | undefined; readonly row: Row }>();
    const rowOf = (line: Line, before: Line | undefined): Row => {
      const kept = made.get(line);
      if (kept !== undefined && kept.before === before) return kept.row;
      const row = { line, gap: before === undefined ? "" : gap(line.at - before.at) };
      made.set(line, { before, row });
      return row;
    };
    // While paused, what the log held: the lines heard since are not read, so they draw nothing here.
    const source = () => {
      const now = get(hold);
      return now._tag === "Paused" ? now.lines : lines();
    };
    const shown = memo(
      () => {
        const words = get(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
        const showDeltas = get(deltas);
        const rows: Row[] = [];
        let before: Line | undefined;
        for (const line of source()) {
          // Streamed output (model deltas, tool output) is hidden until asked for.
          if (!showDeltas && category(line) === "delta") continue;
          if (words.length > 0) {
            const text = textOf(line);
            if (!words.every((word) => (word.startsWith("-") && word.length > 1 ? !text.includes(word.slice(1)) : text.includes(word)))) continue;
          }
          rows.push(rowOf(line, before));
          before = line;
        }
        return rows;
      },
      { equals: sameRows },
    );
    const chosen = memo(() => {
      const key = get(selected);
      return key === undefined ? undefined : source().find((line) => String(line.seq) === key);
    });
    const waiting = memo(() => lines().length === 0);
    // A row's cells, made once, so the table keeps a row whose line and gap stay the same (`keepRows`).
    const cells = (h: LiveH, row: Row) => {
      const { line } = row;
      const session = sessionOf(line);
      return [
        h.td.class("dt-code dt-muted").children(clockTime(line.at)),
        h.td.class("dt-code dt-muted dt-num").children(row.gap),
        h.td.class("dt-code dt-muted").children(streamOf(line)),
        h.td.class(`dt-code log-type is-${category(line)}`).children(typeOf(line)),
        h.td
          .class("dt-code")
          .children(
            session === undefined
              ? h.span.class("dt-muted").children("·")
              : h.a.attrs({ href: router.href(ThreadRoute, { id: session, view: "trajectory" }), "data-tip": "Open its trajectory" }).children(session),
          ),
        h.td.class("dt-code dt-muted dt-num").children(line.kind === "event" ? size(line.bytes) : ""),
        h.td.class("dt-code").children(describe(line)),
      ];
    };
    return { shown, chosen, waiting, cells };
  });

  const shown = log.shown();
  const chosen = log.chosen();
  const showDeltas = get(deltas);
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
          PauseChip(h, { key: "pause", props: { hold, lines: props.lines, heard: props.heard } }),
          h.button
            .key("clear")
            .class("dt-chip")
            .on("click", () => {
              props.clear();
              select(undefined);
              // Paused, it holds nothing now, and counts from here.
              if (peek(hold)._tag === "Paused") set(hold, paused([], props.heard()));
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
                key: rowKey,
                selected: get(selected),
                onSelect: select,
                onClear: () => select(undefined),
                empty: log.waiting() ? "Waiting for events…" : "No events match",
                keepRows: true,
                children: log.cells,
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
      LogStatus(h, { props: { client: props.client, lines: props.lines, shown: log.shown } }),
    );
});
