import type { View } from "@effect/ui";
import { currentOwner, get, local, memo, onMount, owned, ref, root, runWithOwner, set, stateOf, untrack, view } from "@lemma/web";
import type { Accessor, LiveH, Owner, State } from "@lemma/web";
import type { PluginStatus, SpanRecord } from "@lemma/contracts";
import { Chips, FilterField, PLUGIN_PANEL, rowKeys, SelectableTable } from "@lemma/devtools/web";
import { XIcon } from "@lemma/look";
import { ThreadRoute } from "@lemma/sessions";
import { clockTime } from "@lemma/web/format";
import { createTrace, hostTrace, pageTrace, spanTime as ms } from "./model.ts";
import type { TraceModel } from "./model.ts";
import { matcher, narrowedBy, parseQuery, turnOrder } from "./query.ts";
import { contains, flatten, forest, profile } from "./tree.ts";
import type { SpanNode } from "./tree.ts";

import type { Deps, Mode, Which } from "./web.ts";

/* The Trace panel's views (see `devtools.trace`'s web half), loaded the first time the devtools show it. */

/** One drawn node: what a helper here returns, so a list of them is a list of children. */
type Node = View.Content<any, never>;

/** How many traces (root spans) the list draws: the newest that match. */
const ROOTS = 200;

const WHICH: readonly { readonly id: Which; readonly label: string }[] = [
  { id: "host", label: "Host" },
  { id: "page", label: "Page" },
];

const MODES: readonly { readonly id: Mode; readonly label: string }[] = [
  { id: "spans", label: "Spans" },
  { id: "plugins", label: "Plugins" },
  { id: "changes", label: "Changes" },
  { id: "faults", label: "Faults" },
];

const pluginOf = (span: SpanRecord) => (typeof span.attributes["plugin.id"] === "string" ? (span.attributes["plugin.id"] as string) : undefined);

/** The latest `focusSpans`: an earlier one still waiting for its table gives way to it. */
let focusing = 0;

/**
 * Focus goes back to the Spans view's table in the panel `root` (the trace's `.trc`), on the row of `id` when it shows:
 * where a view or the details that had it went away from (Enter on a plugin, a fault; closing the details). A view is
 * drawn after the change that shows it, so focus waits for the table to be drawn.
 */
const focusSpans = (root: Element | undefined, id?: string) => {
  const ticket = ++focusing;
  const attempt = () => {
    const table = root?.querySelector<HTMLElement>('table[aria-label="Spans"]');
    if (table === undefined || table === null) return false;
    const row = id === undefined ? null : table.querySelector<HTMLElement>(`tbody tr[data-key="${CSS.escape(id)}"]`);
    (row ?? table).focus();
    return true;
  };
  queueMicrotask(() => {
    if (root === undefined || ticket !== focusing || attempt()) return;
    const observer = new MutationObserver(() => {
      if (ticket !== focusing || !root.isConnected || attempt()) observer.disconnect();
    });
    observer.observe(root, { childList: true, subtree: true });
  });
};

/** What the panel shares between its views: the trace shown, its filter, and the span selected. */
interface Shown {
  readonly which: Which;
  readonly trace: TraceModel;
  readonly query: Accessor<string>;
  readonly setQuery: (query: string) => void;
  readonly setMode: (mode: Mode) => void;
  readonly selected: Accessor<string | undefined>;
  readonly select: (id: string | undefined) => void;
  readonly deps: Deps;
  /** The panel's element (`.trc`), in which focus finds where to go back to as a view or the details go. */
  readonly root: () => HTMLElement | undefined;
}

/** A plugin's id, linking to it in the Plugins panel. A click on it is its own, not its row's. */
const PluginLink = (h: LiveH, shown: Shown, id: string | undefined): Node =>
  id === undefined
    ? h.span.class("dt-muted").children("—")
    : h.button
        .class("dt-link dt-code")
        .on("click", () => (shown.deps.devtools.show(PLUGIN_PANEL, `${shown.which === "host" ? "host" : "web"}:${id}`), undefined))
        .children(id);

/** The selected span: its timing, its attributes, and where it leads. Drawn anew for each span. */
const SpanDetails = (h: LiveH, shown: Shown, span: SpanRecord): Node => {
  const attribute = (key: string) => (typeof span.attributes[key] === "string" ? (span.attributes[key] as string) : undefined);
  const narrow = (query: string) => {
    shown.setQuery(query);
    shown.select(undefined);
  };
  /** Closes the details, focus going back to the span's row. */
  const close = () => {
    shown.select(undefined);
    focusSpans(shown.root(), span.id);
  };
  // Escape in the details closes them: a native listener, since it cancels the key.
  const escape = (aside: HTMLElement) => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    aside.addEventListener("keydown", keydown);
    return () => aside.removeEventListener("keydown", keydown);
  };
  const session = attribute("session.id");
  const turn = attribute("turn.id");
  const call = attribute("tool.call.id");
  const plugin = pluginOf(span);
  return h.aside
    .key(span.id)
    .class("dt-details dt-side")
    .attr("aria-label", "Span details")
    .onMount(ref(escape))
    .children(
      h.div.class("dt-details-title").children(
        h.strong.class("dt-code trc-title tw:truncate").children(span.name),
        h.button
          .class("dt-close trc-end")
          .attrs({ "aria-label": "Close details", "data-tip": "Close (Esc)" })
          .on("click", () => (close(), undefined))
          .children(XIcon(h)),
      ),
      h.div.class("dt-side-body").children(
        h.dl
          .class("dt-facts")
          .children(
            h.dt("Span"),
            h.dd.class("dt-code").children(span.name),
            h.dt("Plugin"),
            h.dd(PluginLink(h, shown, plugin)),
            h.dt("Started"),
            h.dd(clockTime(span.start)),
            h.dt("Took"),
            h.dd(ms(span.ms)),
            h.dt("Status"),
            h.dd.class(span.status === "error" && "dt-err").children(span.status),
            ...(span.error ? [h.dt.key("error").children("Error"), h.dd.key("error-is").class("dt-err").children(span.error)] : []),
          ),
        (session ?? turn ?? call ?? plugin)
          ? h.div
              .class("trc-narrow")
              .attrs({ role: "group", "aria-label": "Narrow the trace" })
              .children(
                session
                  ? h.a
                      .key("session")
                      .class("dt-chip")
                      .attr("href", shown.deps.router.href(ThreadRoute, { id: session, view: "trajectory" }))
                      .children("Thread's trajectory")
                  : null,
                turn
                  ? h.button
                      .key("turn")
                      .class("dt-chip")
                      .on("click", () => (narrow(`turn:${turn}`), undefined))
                      .children("This turn")
                  : null,
                call
                  ? h.button
                      .key("call")
                      .class("dt-chip")
                      .on("click", () => (narrow(`tool:${call}`), undefined))
                      .children("This tool call")
                  : null,
                plugin
                  ? h.button
                      .key("plugin")
                      .class("dt-chip")
                      .on("click", () => (narrow(`plugin:${plugin}`), undefined))
                      .children("This plugin")
                  : null,
              )
          : null,
        h.table
          .class("dt-table")
          .attr("aria-label", "Attributes")
          .children(
            h.tbody(
              Object.entries(span.attributes)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, value]) => h.tr.key(key).children(h.td.class("dt-code").children(key), h.td.class("dt-code").children(String(value)))),
            ),
          ),
      ),
    );
};

/** The spans under each trace's root, worked out once for a root: a trace whose spans did not change keeps its node. */
const under = new WeakMap<SpanNode, ReturnType<typeof flatten>>();
const underOf = (root: SpanNode) => {
  let found = under.get(root);
  if (found === undefined) under.set(root, (found = flatten(root).slice(1)));
  return found;
};

/**
 * A span under a trace's root, as a row of its waterfall: its bar where it ran within the trace. Drawn with `h.lazy`,
 * so it depends only on its arguments, and a row whose span, place, match, and selection stay the same is not drawn
 * again for a batch.
 */
const waterfallRow = (h: LiveH, node: SpanNode, root: SpanNode, depth: number, dim: boolean, selected: boolean, shown: Shown): Node => {
  const start = root.span.start;
  const width = Math.max(root.span.ms, 0.001);
  return h.tr
    .key(node.span.id)
    .class(dim && "trc-dim")
    .attrs({ "data-row": "", "data-key": node.span.id, "data-selected": String(selected), "aria-selected": String(selected), tabindex: "-1" })
    .children(
      h.td
        .class("dt-code trc-name")
        .style({ paddingLeft: `${6 + depth * 14}px` })
        .attr("title", node.span.error)
        .children(node.span.name),
      h.td(PluginLink(h, shown, pluginOf(node.span))),
      h.td.class("dt-num").children(ms(node.span.ms)),
      h.td
        .class("trc-bar-cell")
        .attr("aria-hidden", "true")
        .children(
          h.div
            .class("trc-bar", node.span.status === "error" && "trc-bar-error")
            .style({ left: `${((node.span.start - start) / width) * 100}%`, width: `${Math.max(0.5, (node.span.ms / width) * 100)}%` }),
        ),
    );
};

/** The spans under a trace's root, as a waterfall: each span's bar where it ran within the trace. Rows of the Spans table. */
const Waterfall = (h: LiveH, shown: Shown, root: SpanNode, matches: (span: SpanRecord) => boolean, selected: string | undefined): Node[] =>
  underOf(root).map(({ node, depth }) => h.lazy(waterfallRow, node, root, depth, !matches(node.span), selected === node.span.id, shown));

/** A trace's row: its root span, and how many spans are under it. Drawn with `h.lazy`, as a waterfall's rows are. */
const rootRow = (h: LiveH, root: SpanNode, open: boolean, selected: boolean, shown: Shown): Node => {
  const id = root.span.id;
  return h.tr
    .key(id)
    .attrs({
      "data-row": "",
      "data-key": id,
      "data-selected": String(selected),
      "aria-selected": String(selected),
      "aria-expanded": root.children.length > 0 ? String(open) : undefined,
      tabindex: "-1",
    })
    .children(
      h.td
        .class("dt-code trc-name")
        .attr("title", root.span.error)
        .children(
          // A trace with nothing under it has nothing to open: its place is kept, so the names line up.
          h.span
            .class("trc-caret")
            .attr("aria-hidden", "true")
            .children(root.children.length === 0 ? "" : open ? "▾" : "▸"),
          root.span.name,
          root.children.length > 0 ? h.span.class("dt-muted").children(` · ${root.size - 1} under it`) : null,
        ),
      h.td(PluginLink(h, shown, pluginOf(root.span))),
      h.td.class("dt-num", root.span.status === "error" && "dt-err").children(ms(root.span.ms)),
      h.td.class("dt-muted").children(clockTime(root.span.start)),
    );
};

/** The traces that hold a span the filter picks, newest first; one opened shows its waterfall. */
const SpansView = view<{ readonly shown: Shown }>("SpansView", (h, props, model) => {
  const { shown } = props;
  const made = owned(model, "spans", () => {
    const spans = () => shown.trace.spans();
    const matches = memo(() => matcher(parseQuery(shown.query()), turnOrder(spans())));
    // A trace whose spans did not change keeps its node, so its row and open waterfall are not worked out again each batch.
    let kept = new Map<string, SpanNode>();
    const roots = memo(() => {
      const steady = forest(spans()).map((root) => {
        const before = kept.get(root.span.id);
        return before !== undefined && before.span === root.span && before.size === root.size ? before : root;
      });
      kept = new Map(steady.map((root) => [root.span.id, root]));
      return steady;
    });
    const listed = memo(() => {
      const found: SpanNode[] = [];
      const all = roots();
      for (let index = all.length - 1; index >= 0 && found.length < ROOTS; index--) if (contains(all[index]!, matches())) found.push(all[index]!);
      return found;
    });
    // Shown with a span in a trace selected (a fault's, from the Faults view), its trace opens, so its row shows.
    const opened = untrack(() => {
      const id = shown.selected();
      const root = id === undefined ? undefined : roots().find((candidate) => candidate.span.id !== id && contains(candidate, (span) => span.id === id));
      return root === undefined ? [] : [root.span.id];
    });
    // The instance's, so it goes when the instance does.
    const openState = stateOf<ReadonlySet<string>>(currentOwner()!, new Set(opened));
    const open = () => get(openState);
    const setOpen = (next: ReadonlySet<string> | ((was: ReadonlySet<string>) => ReadonlySet<string>)) => set(openState, next);
    const toggle = (id: string) =>
      setOpen((was) => {
        const next = new Set(was);
        if (!next.delete(id)) next.add(id);
        return next;
      });
    const selected = memo(() => spans().find((span) => span.id === shown.selected()));
    /** A trace's row clicked, or Enter on it: opens its waterfall and shows its details; again, closes both. */
    const openRoot = (root: SpanNode) => {
      const closing = open().has(root.span.id) && shown.selected() === root.span.id;
      if (closing || !open().has(root.span.id)) toggle(root.span.id);
      shown.select(closing ? undefined : root.span.id);
    };
    // The arrows select a row (a trace's too, without opening it); Enter opens a trace, or selects a span in one.
    const keys = rowKeys(
      (id) => shown.select(id),
      () => shown.select(undefined),
      (id) => {
        const root = listed().find((candidate) => candidate.span.id === id);
        if (root === undefined) shown.select(id);
        else openRoot(root);
      },
    );
    /** The table's keys and its rows' clicks: a trace's row opens it, a span's selects it, or clears it when it is the one selected. */
    const attach = (table: HTMLTableElement) => {
      const keydown = (event: KeyboardEvent) => keys(event as KeyboardEvent & { readonly currentTarget: HTMLElement });
      const click = (event: MouseEvent) => {
        if (!(event.target instanceof Element)) return;
        const row = event.target.closest<HTMLElement>("tr[data-row]");
        if (row === null || row.closest("table") !== table) return;
        // A click on a plugin's link in a row is the link's.
        const control = event.target.closest("a, button");
        if (control !== null && row.contains(control)) return;
        const id = row.dataset.key!;
        const root = listed().find((candidate) => candidate.span.id === id);
        if (root !== undefined) openRoot(root);
        else shown.select(shown.selected() === id ? undefined : id);
      };
      table.addEventListener("keydown", keydown);
      table.addEventListener("click", click);
      return () => {
        table.removeEventListener("keydown", keydown);
        table.removeEventListener("click", click);
      };
    };
    return { spans, matches, listed, open, selected, attach };
  });
  const spans = made.spans();
  const listed = made.listed();
  const matches = made.matches();
  const open = made.open();
  const selected = shown.selected();
  const span = made.selected();
  return h.div.class("dt-split").children(
    h.div
      .class("dt-main")
      .attr("tabindex", "-1")
      .children(
        h.table
          .class("dt-table trc-table")
          .attrs({ "aria-label": "Spans", role: "grid", tabindex: "0" })
          .onMount(ref(made.attach))
          .children(
            h.thead(
              h.tr(
                h.th("Span"),
                h.th.style({ width: "160px" }).children("Plugin"),
                h.th.style({ width: "80px" }).class("dt-num").children("Took"),
                h.th.style({ width: "34%" }).children("When, within its trace"),
              ),
            ),
            h.tbody(
              listed.length === 0
                ? [
                    h.tr(
                      h.td
                        .attr("colspan", "4")
                        .class("dt-muted")
                        .children(spans.length === 0 ? "No spans yet" : "No spans match"),
                    ),
                  ]
                : listed.flatMap((root) => {
                    const isOpen = open.has(root.span.id);
                    return [h.lazy(rootRow, root, isOpen, selected === root.span.id, shown), ...(isOpen ? Waterfall(h, shown, root, matches, selected) : [])];
                  }),
            ),
          ),
      ),
    span === undefined ? null : SpanDetails(h, shown, span),
  );
});

/** Each plugin's spans: how many, their time, their own time, the slowest, and how many failed. */
const PluginsView = view<{ readonly shown: Shown }>("PluginsView", (h, props, model) => {
  const { shown } = props;
  // The trees of every span, so a span's own time leaves out its children though the filter does not pick them.
  const rows = owned(model, "rows", () =>
    memo(() => {
      const spans = shown.trace.spans();
      return profile(forest(spans), matcher(parseQuery(shown.query()), turnOrder(spans)));
    }),
  );
  const chosen = local<string | undefined>(model, "chosen", undefined);
  const narrowTo = (plugin: string) => {
    shown.setQuery(narrowedBy(shown.query(), "plugin", plugin));
    shown.setMode("spans");
    // This view goes, with the row focused: focus goes on to the spans it narrowed to.
    focusSpans(shown.root());
  };
  return h.div
    .class("dt-main")
    .attr("tabindex", "-1")
    .children(
      SelectableTable(h, {
        props: {
          label: "Plugins by time",
          columns: [
            { title: "Plugin" },
            { title: "Spans", class: "dt-num" },
            { title: "Own", class: "dt-num" },
            { title: "Total", class: "dt-num" },
            { title: "p95", class: "dt-num" },
            { title: "Max", class: "dt-num" },
            { title: "Slowest" },
            { title: "Failed", class: "dt-num" },
          ],
          rows: rows(),
          key: (row) => row.plugin,
          selected: get(chosen),
          onSelect: (key) => set(chosen, key),
          onClear: () => set(chosen, undefined),
          onOpen: narrowTo,
          empty: "No plugin's spans match",
          children: (h, row) => [
            h.td(PluginLink(h, shown, row.plugin)),
            h.td.class("dt-num").children(String(row.spans)),
            h.td.class("dt-num").children(ms(row.self)),
            h.td.class("dt-num").children(ms(row.total)),
            h.td.class("dt-num").children(ms(row.p95)),
            h.td.class("dt-num").children(ms(row.max)),
            h.td.class("dt-code").children(row.slowest),
            h.td.class("dt-num", row.errors > 0 && "dt-err").children(String(row.errors)),
          ],
        },
      }),
    );
});

const ids = (h: LiveH, list: readonly string[]): Node | string => (list.length === 0 ? h.span.class("dt-muted").children("—") : list.join(", "));

/** The composition's changes, newest first: what each started, stopped, and restarted, or why it was refused. */
const ChangesView = (h: LiveH, shown: Shown): Node => {
  const changes = shown.trace.changes();
  return h.div
    .class("dt-main")
    .attr("tabindex", "-1")
    .children(
      h.table
        .class("dt-table trc-changes")
        .attr("aria-label", "Composition changes")
        .children(
          h.thead(
            h.tr(
              h.th.style({ width: "96px" }).children("When"),
              h.th.style({ width: "84px" }).children("Cause"),
              h.th("Started"),
              h.th("Stopped"),
              h.th("Restarted"),
              h.th("Failed"),
            ),
          ),
          h.tbody(
            changes.length === 0
              ? [h.tr(h.td.attr("colspan", "6").class("dt-muted").children("No changes yet"))]
              : changes.map((change) =>
                  h.tr
                    .attrs({ "data-row": "", title: change.subjects?.join(", ") })
                    .children(
                      h.td.class("dt-muted dt-wrap").children(clockTime(change.at)),
                      h.td.class("dt-wrap").children(change.cause),
                      ...(change.refused === undefined
                        ? [
                            h.td.class("dt-wrap").children(ids(h, change.started)),
                            h.td.class("dt-wrap").children(ids(h, change.stopped)),
                            h.td.class("dt-wrap").children(ids(h, change.restarted)),
                            h.td.class("dt-wrap", change.failed.length > 0 && "dt-err").children(ids(h, change.failed)),
                          ]
                        : [h.td.attr("colspan", "4").class("dt-err dt-wrap").children(`Refused: ${change.refused}`)]),
                    ),
                ),
          ),
        ),
    );
};

/** What went wrong: each plugin's recent faults, and the spans that failed. */
const FaultsView = view<{ readonly shown: Shown; readonly plugins: Accessor<readonly PluginStatus[]> }>("FaultsView", (h, props, model) => {
  const { shown } = props;
  const made = owned(model, "faults", () => ({
    faults: memo(() =>
      props
        .plugins()
        .flatMap((plugin) => (plugin.faults ?? []).map((fault) => ({ plugin: plugin.id, fault })))
        .sort((a, b) => b.fault.at - a.fault.at),
    ),
    failed: memo(() =>
      shown.trace
        .spans()
        .filter((span) => span.status === "error")
        .reverse(),
    ),
  }));
  const chosen = local<string | undefined>(model, "chosen", undefined);
  /** A failed span, in the Spans view: among its turn's, or every failed one's. */
  const showSpan = (span: SpanRecord) => {
    shown.setQuery(span.attributes["turn.id"] === undefined ? "status:error" : `turn:${String(span.attributes["turn.id"])}`);
    shown.select(span.id);
    shown.setMode("spans");
    focusSpans(shown.root(), span.id);
  };
  const faults = made.faults();
  const failed = made.failed();
  return h.div
    .class("dt-main")
    .attr("tabindex", "-1")
    .children(
      h.table
        .class("dt-table")
        .attr("aria-label", "Plugin faults")
        .children(
          h.thead(
            h.tr(
              h.th.style({ width: "96px" }).children("When"),
              h.th.style({ width: "180px" }).children("Plugin"),
              h.th.style({ width: "140px" }).children("Where"),
              h.th("Fault"),
            ),
          ),
          h.tbody(
            faults.length === 0
              ? [h.tr(h.td.attr("colspan", "4").class("dt-muted").children("No plugin has faulted"))]
              : faults.map(({ plugin, fault }) =>
                  h.tr
                    .attr("data-row", "")
                    .children(
                      h.td.class("dt-muted").children(clockTime(fault.at)),
                      h.td(PluginLink(h, shown, plugin)),
                      h.td.class("dt-code").children(fault.operation ?? fault.phase),
                      h.td.class("dt-err").children(fault.message),
                    ),
                ),
          ),
        ),
      SelectableTable(h, {
        props: {
          label: "Failed spans",
          columns: [{ title: "When", width: "96px" }, { title: "Plugin", width: "180px" }, { title: "Span", width: "140px" }, { title: "Error" }],
          rows: failed,
          key: (span) => span.id,
          selected: get(chosen),
          onSelect: (key) => set(chosen, key),
          onClear: () => set(chosen, undefined),
          onOpen: (id) => {
            const span = made.failed().find((candidate) => candidate.id === id);
            if (span !== undefined) showSpan(span);
          },
          empty: "No span the trace kept failed",
          children: (h, span) => [
            h.td.class("dt-muted").children(clockTime(span.start)),
            h.td(PluginLink(h, shown, pluginOf(span))),
            h.td.class("dt-code").children(span.name),
            h.td.class("dt-err").children(span.error ?? "failed"),
          ],
        },
      }),
    );
});

/** One trace (the host's or the page's) as the panel shows it: what its views share, until another trace is shown. */
interface Session {
  readonly which: Which;
  readonly shown: Shown;
  /** Reads the trace again, as the plugin's action. */
  readonly refresh: () => void;
  readonly dispose: () => void;
}

/** The host's trace, or the page's, in the view picked (`PanelState`). */
export const TracePanel = view<{ readonly deps: Deps }>("TracePanel", (h, props, model) => {
  const { deps } = props;
  const { which, setWhich, mode, setMode, query, setQuery } = deps.state;
  // The trace shown, made again when the panel shows the other one, and ended when either goes; and the panel's element.
  // The instance's owner holds the trace's root, so the root ends when the instance unmounts.
  const held = owned(model, "trace", (): { readonly owner: Owner | undefined; session: Session | undefined; element: HTMLElement | undefined } => ({
    owner: currentOwner(),
    session: undefined,
    element: undefined,
  }));
  const name = which();
  if (held.session?.which !== name) {
    held.session?.dispose();
    held.session = untrack(() =>
      runWithOwner(held.owner, () =>
        root((dispose): Session => {
          const trace = createTrace(name === "host" ? hostTrace(deps.client) : pageTrace(deps.page));
          const refresh = deps.plugin.action("read the trace", () => trace.refresh());
          onMount(refresh);
          // The session's root's, so it goes when the session does.
          const selected: State<string | undefined> = stateOf<string | undefined>(currentOwner()!, undefined);
          const shown: Shown = {
            which: name,
            trace,
            query,
            setQuery,
            setMode,
            selected: () => get(selected),
            select: (id) => set(selected, id),
            deps,
            root: () => held.element,
          };
          return { which: name, shown, refresh, dispose };
        }),
      ),
    );
  }
  const { shown, refresh } = held.session;
  const { trace } = shown;
  const error = trace.error();
  const shownMode = mode();
  return h.div
    .class("dt-scope trc")
    .attr("aria-label", "Trace panel")
    .onMount(
      ref<HTMLElement>((element) => {
        held.element = element;
        return () => {
          if (held.element === element) held.element = undefined;
        };
      }),
    )
    .children(
      h.div
        .class("dt-toolbar")
        .attrs({ role: "toolbar", "aria-label": "Which trace" })
        .children(
          ...(Chips(h, { props: { options: WHICH, value: name, onChange: setWhich } }) as Node[]),
          h.span.class("dt-sep"),
          ...(Chips(h, { props: { options: MODES, value: shownMode, onChange: setMode } }) as Node[]),
        ),
      h.div
        .key(`toolbar:${name}`)
        .class("dt-toolbar")
        .attrs({ role: "toolbar", "aria-label": "Trace toolbar" })
        .children(
          FilterField(h, {
            props: { label: "Filter spans", placeholder: "Filter: plugin:tools turn:2 slow:>5ms status:error …", value: query(), onInput: setQuery },
          }),
          h.button
            .class("dt-chip")
            .on("click", () => (refresh(), undefined))
            .children("Refresh"),
          h.span.class("dt-sep"),
          h.span.class("dt-muted trc-count").children(`${trace.spans().length} spans · ${trace.changes().length} changes`),
          error === undefined ? null : h.span.class("dt-err").children(error),
        ),
      shownMode === "spans"
        ? SpansView(h, { key: `spans:${name}`, props: { shown } })
        : shownMode === "plugins"
          ? PluginsView(h, { key: `plugins:${name}`, props: { shown } })
          : shownMode === "changes"
            ? ChangesView(h, shown)
            : FaultsView(h, { key: `faults:${name}`, props: { shown, plugins: name === "host" ? deps.host.list : deps.web.list } }),
    );
});
