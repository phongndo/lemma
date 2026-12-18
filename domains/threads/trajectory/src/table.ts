import { formatCost, formatDuration, formatTokens } from "@lemma/client/format";
import { contentText } from "@lemma/llm";
import { RECORD_KIND_LABEL, rebuildRequest, recordDuration, recordFailed, recordName, recordRequest, recordWithin, sortRecords } from "@lemma/sessions";
import type { AssistantRecord, LedgerRecord, LedgerSpan } from "@lemma/sessions";
import { get, latest, local, owned, ref, set, view } from "@lemma/web";
import type { LiveH } from "@lemma/web";
import { inputTokens, ledgerStats, ttftPercent } from "./scale.ts";
import type { Scale } from "./scale.ts";
import { clockTime } from "@lemma/web/format";
import { stepFor } from "@lemma/web/keys";
import { TrajectoryActions } from "@lemma/threads";
import { itemsWhere, runItem } from "@lemma/frame";
import type { One, View, SortKey } from "./state.ts";

/** How much of a text a cell cuts short its tooltip shows. */
const TIP = 200;

type ColumnKey = SortKey | "initiator" | "waterfall";
const COLUMNS: readonly { key: ColumnKey; label: string; class: string; sortable: boolean }[] = [
  { key: "name", label: "Name", class: "trj-c-name", sortable: true },
  { key: "status", label: "Status", class: "trj-c-status", sortable: true },
  { key: "type", label: "Type", class: "trj-c-type", sortable: true },
  { key: "initiator", label: "Initiator", class: "trj-c-init", sortable: false },
  { key: "tokens", label: "Tokens", class: "trj-c-tok dt-num", sortable: true },
  { key: "duration", label: "Time", class: "trj-c-time dt-num", sortable: true },
  { key: "waterfall", label: "Waterfall", class: "trj-c-wf", sortable: false },
];
/**
 * The columns a table narrower than its widths (px) leaves out, widest first and so least needed first, so the names
 * and the waterfall keep their room: a record's type shows in its dot, and its initiator in its details.
 */
const NARROW: readonly { below: number; drops: readonly ColumnKey[] }[] = [
  { below: 640, drops: ["type", "initiator"] },
  { below: 540, drops: ["status"] },
];

/** How many of `NARROW`'s widths `width` is under: the table's columns change only when this does, not with every pixel. */
export const narrowLevel = (width: number): number => NARROW.filter((step) => width < step.below).length;

export interface TableProps {
  readonly records: readonly LedgerRecord[];
  readonly visible: readonly LedgerRecord[];
  readonly scale: Scale;
  readonly ledgerSpans: ReadonlyMap<string, LedgerSpan>;
  readonly now: number;
  readonly compact: boolean;
  /** How narrow its scroller is (`narrowLevel`), which decides which columns fit. */
  readonly level: number;
}

/** A menu open on a record, at a point of the viewport. */
interface MenuAt {
  readonly x: number;
  readonly y: number;
  readonly record: LedgerRecord;
}

/** Each opening of the menu: a menu opened again is drawn anew, so it places itself and takes the focus again. */
const openings = new WeakMap<object, string>();
let opened = 0;
const openingOf = (at: MenuAt) => {
  let found = openings.get(at);
  if (found === undefined) openings.set(at, (found = `menu-${++opened}`));
  return found;
};

/** The records' table with its waterfall column, the row's context menu, and the status bar under them. */
export function createTable(shared: View) {
  const {
    selection,
    equalDurations,
    groupTurns,
    collapsed,
    setCollapsed,
    setQuery,
    sort,
    setSort,
    range,
    zoom,
    menu,
    setMenu,
    select,
    firstLine,
    json,
    copy,
    statusOf,
    wheelZoom,
    deps,
    rowElements,
  } = shared;

  /** One row's bar in the waterfall column, on the same axis and zoom as the overview. */
  function Waterfall(h: LiveH, props: { record: LedgerRecord; span: LedgerSpan | undefined; scale: Scale; index: number; count: number; now: number }): One {
    const span = props.span;
    const bounds =
      span === undefined
        ? undefined
        : equalDurations()
          ? { from: props.index / props.count, to: (props.index + 0.8) / props.count }
          : { from: props.scale.fraction(span.start), to: props.scale.fraction(span.end ?? props.now) };
    const pct = (f: number) => ((f - zoom().start) / (zoom().end - zoom().start)) * 100;
    const ttft = span === undefined ? undefined : ttftPercent(span);
    return h.div.class("trj-wf").children(
      bounds === undefined || span === undefined
        ? null
        : h.div
            .class("trj-wf-bar", ttft !== undefined && !equalDurations() && "has-ttft")
            .attrs({
              "data-kind": props.record.kind,
              "data-error": String(span.error),
              "data-running": String(span.end === undefined),
              "data-motion": span.end === undefined ? "true" : undefined,
              "data-tip": `${clockTime(span.start)}${span.end === undefined ? " · running" : ` · ${formatDuration(span.end - span.start)}`}${span.ttft === undefined ? "" : ` · TTFT ${formatDuration(span.ttft)}`}`,
            })
            .style({ left: `${pct(bounds.from)}%`, width: `max(2px, ${pct(bounds.to) - pct(bounds.from)}%)`, "--ttft": `${ttft ?? 0}%` }),
    );
  }

  /** A tooltip with the whole of a text a cell cuts short, up to a length a tooltip holds. */
  const tipOf = (text: string) => (text.length > TIP ? `${text.slice(0, TIP)}…` : text);

  function NameCell(h: LiveH, r: LedgerRecord): One {
    return h.span.class("trj-name").children(
      h.i.class("trj-dot").attrs({ "data-kind": r.kind, "data-error": String(recordFailed(r)) }),
      r.kind === "tool"
        ? h.span
            .class("trj-text", "tw:truncate")
            .attr("data-tip", tipOf(`${r.run.call.name} ${JSON.stringify(r.run.call.arguments)}`))
            .children(
              h.span.class("trj-call-name").children(r.run.call.name),
              h.span.class("trj-call-args").children(` ${JSON.stringify(r.run.call.arguments)}`),
            )
        : h.span
            .class(
              "trj-text",
              "tw:truncate",
              (r.kind === "system" || (r.kind === "assistant" && !firstLine(contentText(r.message.content)) && !r.failed)) && "trj-muted",
              recordFailed(r) && "trj-error",
            )
            .attr("data-tip", tipOf(recordName(r)))
            .children(recordName(r)),
    );
  }

  type Row =
    | { readonly type: "record"; readonly record: LedgerRecord; readonly index: number }
    | { readonly type: "turn"; readonly turn: LedgerRecord["turn"]; readonly count: number };

  const toggleTurn = (turnId: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(turnId)) next.add(turnId);
      return next;
    });

  /**
   * The table. A row's click selects it; a right click (or the menu key) opens its menu, a native listener on the table
   * since it cancels the browser's menu and reads the row's box. Each row is keyed by its record (a turn's by its turn),
   * so a row that stays keeps its element, and the focus in it: a turn's opened or closed by its button stays focused.
   */
  const Table = view<TableProps>("TrajectoryTable", (h, props, model) => {
    const now = latest(model, "props", props);
    const inRange = (record: LedgerRecord) => {
      const r = range();
      return r === undefined || recordWithin(record, props.ledgerSpans.get(record.id), r.from, r.to, props.now);
    };
    const sorted = sortRecords(props.visible, sort().key, sort().desc, deps.threads.busy());
    // Group rows open each turn, in time order only; a sorted table is flat, as in DevTools.
    const rows: Row[] = [];
    const grouped = groupTurns() && sort().key === "time";
    const indexOf = new Map(props.records.map((record, index) => [record.id, index]));
    let turn: LedgerRecord["turn"] | undefined;
    for (const record of sorted) {
      if (grouped && record.turn !== turn) {
        turn = record.turn;
        const current = turn;
        rows.push({ type: "turn", turn: current, count: sorted.filter((candidate) => candidate.turn === current).length });
      }
      if (grouped && collapsed().has(record.turn.turnId)) continue;
      rows.push({ type: "record", record, index: indexOf.get(record.id)! });
    }
    const s = selection();
    const selectedId = s?.type === "record" ? s.id : undefined;
    const selectedRequest = s?.type === "request" ? s.eventId : undefined;
    const sortBy = (key: SortKey) =>
      setSort((current) => (current.key === key ? (current.desc ? { key: "time", desc: false } : { key, desc: true }) : { key, desc: false }));
    // Its cells are drawn by these columns, so a column left out takes its cells with it and the rest line up.
    const dropped = NARROW.slice(0, props.level).flatMap((step) => step.drops);
    const columns = props.compact ? COLUMNS.slice(0, 1) : COLUMNS.filter((column) => !dropped.includes(column.key));

    const groupRow = (group: Extract<Row, { type: "turn" }>) => {
      const t = group.turn;
      const open = !collapsed().has(t.turnId);
      const prompt = t.prompt === undefined ? "" : firstLine(contentText(t.prompt.content));
      // A button fills the row, so the keyboard opens and closes the turn as the mouse does, and says which it is.
      return h.tr
        .key(`turn:${t.turnId}`)
        .class("trj-group")
        .attr("data-turn", t.turnId)
        .children(
          h.td.attr("colspan", String(columns.length)).children(
            h.button
              .class("trj-group-row")
              .attrs({ type: "button", "aria-expanded": String(open) })
              .on("click", () => (toggleTurn(t.turnId), undefined))
              .children(
                h.span
                  .class("trj-caret")
                  .attrs({ "data-open": String(open), "aria-hidden": "true" })
                  .children("▶"),
                h.span.class("trj-group-label").children(`Turn ${t.index}`),
                h.span
                  .class("trj-group-prompt", "tw:truncate")
                  .attr("data-tip", prompt === "" ? undefined : tipOf(prompt))
                  .children(prompt),
                h.span
                  .class("trj-group-meta")
                  .children(
                    `${group.count} records · ${t.steps.length} requests${t.endedAt === undefined ? " · running" : ` · ${formatDuration(t.endedAt - t.startedAt)}`}${t.end !== undefined && t.end.reason !== "done" ? ` · ${t.end.reason}` : ""}`,
                  ),
              ),
          ),
        );
    };

    const recordRow = (item: Extract<Row, { type: "record" }>) => {
      const r = item.record;
      const assistant = r.kind === "assistant" ? r : undefined;
      const initiator = r.kind === "tool" || r.kind === "assistant" ? r.step.request : r.kind === "system" ? r.request : undefined;
      const number =
        r.kind === "assistant" || r.kind === "system"
          ? r.requestNumber
          : r.kind === "tool"
            ? props.records.find((c): c is AssistantRecord => c.kind === "assistant" && c.step === r.step)?.requestNumber
            : undefined;
      const duration = recordDuration(r);
      const usage = assistant?.message.usage;
      const cell = (key: ColumnKey): One => {
        switch (key) {
          case "name":
            return h.td.key(key).class("trj-c-name").children(NameCell(h, r));
          case "status":
            return h.td
              .key(key)
              .class("trj-c-status", recordFailed(r) && "trj-error")
              .children(statusOf(r));
          case "type":
            return h.td.key(key).class("trj-c-type").children(RECORD_KIND_LABEL[r.kind]);
          case "initiator":
            return h.td
              .key(key)
              .class("trj-c-init")
              .children(
                initiator !== undefined && number !== undefined
                  ? h.button
                      .class("trj-link-cell")
                      .attr("data-active", String(selectedRequest === initiator.eventId))
                      .on("click", () => (select({ type: "request", eventId: initiator.eventId }), undefined))
                      .children(`request #${number}`)
                  : h.span.class("trj-muted").children(`turn ${r.turn.index}`),
              );
          case "tokens":
            return h.td
              .key(key)
              .class("trj-c-tok", "dt-num")
              .attr(
                "data-tip",
                usage === undefined
                  ? undefined
                  : `${usage.cacheRead.toLocaleString()} cached · ${(usage.input + usage.cacheWrite).toLocaleString()} new · ${usage.output.toLocaleString()} out`,
              )
              .children(usage === undefined ? "" : `${formatTokens(inputTokens(usage))} / ${formatTokens(usage.output)}`);
          case "duration":
            return h.td
              .key(key)
              .class("trj-c-time", "dt-num")
              .children(duration === undefined ? (r.kind === "assistant" || r.kind === "tool" ? "(pending)" : "") : formatDuration(duration));
          case "waterfall":
            return h.td
              .key(key)
              .class("trj-c-wf")
              .children(
                Waterfall(h, {
                  record: r,
                  span: props.ledgerSpans.get(r.id),
                  scale: props.scale,
                  index: item.index,
                  count: props.records.length,
                  now: props.now,
                }),
              );
          case "time":
            return null;
        }
      };
      return h.tr
        .key(r.id)
        .attrs({
          "data-row": "",
          "data-record": r.id,
          tabindex: "-1",
          "data-kind": r.kind,
          "data-error": String(recordFailed(r)),
          "data-selected": String(selectedId === r.id),
          "aria-selected": String(selectedId === r.id),
          "data-dim": String(!inRange(r)),
        })
        .on("click", () => (select({ type: "record", id: r.id }), undefined))
        .onMount(
          ref<HTMLTableRowElement>((element) => {
            rowElements.set(r.id, element);
            return () => {
              if (rowElements.get(r.id) === element) rowElements.delete(r.id);
            };
          }),
        )
        .children(columns.map((column) => cell(column.key)));
    };

    return h.table
      .class("trj-table", "dt-table", props.compact && "compact")
      .attrs({ role: "grid", "aria-label": "Trajectory records", tabindex: "0" })
      .onMount(
        ref<HTMLTableElement>((table) => {
          const contextMenu = (event: MouseEvent) => {
            if (!(event.target instanceof Element)) return;
            const row = event.target.closest<HTMLTableRowElement>("tr[data-record]");
            if (row === null || row.closest("table") !== table) return;
            const record = now().records.find((candidate) => candidate.id === row.dataset.record);
            if (record === undefined) return;
            event.preventDefault();
            select({ type: "record", id: record.id });
            // From the keyboard (the menu key, Shift+F10) the point may be anywhere: then it opens under the row.
            const box = row.getBoundingClientRect();
            const inside = event.clientY >= box.top && event.clientY <= box.bottom;
            setMenu({ x: inside ? event.clientX : box.left + 24, y: inside ? event.clientY : box.bottom, record });
          };
          table.addEventListener("contextmenu", contextMenu);
          return () => table.removeEventListener("contextmenu", contextMenu);
        }),
      )
      .children(
        h.colgroup(columns.map((column) => h.col.key(column.key).class(column.class))),
        h.thead(
          h.tr(
            columns.map((column) =>
              h.th
                .key(column.key)
                .class(column.class)
                .attrs({
                  "data-sortable": String(column.sortable),
                  "aria-sort": column.sortable ? (sort().key === column.key ? (sort().desc ? "descending" : "ascending") : "none") : undefined,
                })
                .onMount(
                  ref<HTMLTableCellElement>((th) => {
                    if (column.key !== "waterfall") return;
                    const wheel = (event: WheelEvent) => wheelZoom(event, th.getBoundingClientRect());
                    th.addEventListener("wheel", wheel);
                    return () => th.removeEventListener("wheel", wheel);
                  }),
                )
                .children(
                  // A button sorts, so the keyboard reaches it as the mouse does.
                  column.sortable
                    ? h.button
                        .class("trj-sort-button", "tw:truncate")
                        .attr("type", "button")
                        .on("click", () => (sortBy(column.key as SortKey), undefined))
                        .children(
                          column.label,
                          sort().key === column.key
                            ? h.span
                                .class("trj-sort")
                                .attr("aria-hidden", "true")
                                .children(sort().desc ? "▼" : "▲")
                            : null,
                        )
                    : column.label,
                ),
            ),
          ),
        ),
        h.tbody(rows.map((row) => (row.type === "turn" ? groupRow(row) : recordRow(row)))),
      );
  });

  /** A menu item, in its group: separators part the groups (inspect, copy, filter, branch, then what plugins add). */
  interface MenuItem {
    readonly label: string;
    readonly group: "inspect" | "copy" | "filter" | "branch" | "added";
    readonly run: () => void;
  }

  const menuItems = (record: LedgerRecord): MenuItem[] => {
    const request = recordRequest(record);
    const out: MenuItem[] = [];
    if (request !== undefined) out.push({ label: "Inspect request", group: "inspect", run: () => select({ type: "request", eventId: request.eventId }) });
    if (request !== undefined)
      out.push({
        label: "Copy exact request",
        group: "copy",
        run: () => {
          const rebuilt = rebuildRequest(deps.threads.branch(), request.eventId);
          if (rebuilt !== undefined) void copy(json(rebuilt));
        },
      });
    if (record.kind === "tool") {
      out.push({ label: "Copy payload", group: "copy", run: () => void copy(json(record.run.call.arguments)) });
      if (record.run.result !== undefined) out.push({ label: "Copy result", group: "copy", run: () => void copy(contentText(record.run.result!.content)) });
    }
    if (record.kind === "assistant" || record.kind === "user")
      out.push({ label: "Copy text", group: "copy", run: () => void copy(contentText(record.message.content)) });
    out.push({
      label: "Copy as JSON",
      group: "copy",
      run: () => void copy(json(record.kind === "tool" ? record.run : record.kind === "system" ? record.request : record.message)),
    });
    if (record.kind === "tool")
      out.push({ label: `Filter: tool:${record.run.call.name}`, group: "filter", run: () => setQuery(`tool:${record.run.call.name}`) });
    out.push({ label: `Filter: turn:${record.turn.index}`, group: "filter", run: () => setQuery(`turn:${record.turn.index}`) });
    // Records of model calls and tool runs are log events; the next prompt can continue from one of them.
    if (record.kind === "assistant" || record.kind === "tool") {
      out.push({
        label: "Branch from here",
        group: "branch",
        run: () =>
          void deps.threads.checkout(record.id).then((moved) => {
            if (moved) deps.notify.toast({ level: "info", message: "The next prompt continues from the chosen event, on a new branch." });
          }),
      });
    }
    // Then what plugins add: one whose `when` or `run` throws is its plugin's fault, and leaves the menu.
    for (const action of itemsWhere(deps.slots, TrajectoryActions, (each) => each.when?.(record) ?? true)) {
      out.push({ label: action.label, group: "added", run: () => runItem(deps.slots, TrajectoryActions, action, () => action.run(record)) });
    }
    return out;
  };

  /**
   * The menu open on a record: its first item takes the focus, ↑ and ↓ (Home, End) move it, and Escape or Tab closes
   * it, the focus going back to the record's row; its keys stay its own, so the table behind it keeps its selection.
   * It is kept on the screen, however many items it has: placed where it was asked, then moved in once it is measured.
   */
  const Menu = view<{ readonly at: MenuAt }>("TrajectoryMenu", (h, props, model) => {
    const items = owned(model, "items", () => menuItems(props.at.record));
    const placed = local<{ left: number; top: number } | undefined>(model, "placed", undefined);
    const element = local<HTMLDivElement | undefined>(model, "element", undefined);
    const close = () => {
      setMenu(undefined);
      const row = rowElements.get(props.at.record.id);
      const table = get(element)?.closest<HTMLElement>(".trj") ?? null;
      (row?.isConnected ? row : table)?.focus({ preventScroll: true });
    };
    const at = get(placed) ?? { left: props.at.x, top: props.at.y };
    return h.div
      .class("trj-menu")
      .attrs({ role: "menu", "aria-label": "Record actions" })
      .style({ left: `${at.left}px`, top: `${at.top}px` })
      .onMount(
        ref<HTMLDivElement>((menuElement) => {
          set(element, menuElement);
          const box = menuElement.getBoundingClientRect();
          set(placed, {
            left: Math.max(4, Math.min(props.at.x, window.innerWidth - box.width - 4)),
            top: Math.max(4, Math.min(props.at.y, window.innerHeight - box.height - 4)),
          });
          const buttons = () => [...menuElement.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
          buttons()[0]?.focus();
          const keydown = (event: KeyboardEvent) => {
            const all = buttons();
            const index = all.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : stepFor(event.key, index, all.length);
            if (next !== undefined) all[next]?.focus();
            else if (event.key === "Escape" || event.key === "Tab") close();
            else return;
            event.preventDefault();
            event.stopPropagation();
          };
          // A press in it is its own: the page's press outside it closes it.
          const pointerDown = (event: PointerEvent) => event.stopPropagation();
          // The item under the pointer takes the focus, as the keys move it.
          const pointerOver = (event: PointerEvent) => {
            const item = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[role=menuitem]") : null;
            if (item !== null && document.activeElement !== item) item.focus({ preventScroll: true });
          };
          menuElement.addEventListener("keydown", keydown);
          menuElement.addEventListener("pointerdown", pointerDown);
          menuElement.addEventListener("pointerover", pointerOver);
          return () => {
            menuElement.removeEventListener("keydown", keydown);
            menuElement.removeEventListener("pointerdown", pointerDown);
            menuElement.removeEventListener("pointerover", pointerOver);
          };
        }),
      )
      .children(
        items.flatMap((item, index) => [
          index > 0 && items[index - 1]!.group !== item.group ? h.div.key(`sep-${index}`).class("menu-sep").attr("role", "separator") : null,
          h.button
            .key(`item-${index}`)
            .class("trj-menu-item")
            .attrs({ role: "menuitem", tabindex: "-1" })
            .on("click", () => {
              item.run();
              close();
              return undefined;
            })
            .children(item.label),
        ]),
      );
  });

  /** The row's menu while one is open, drawn with the view's `h`: nothing while none is. */
  const ContextMenu = (h: LiveH): One | null => {
    const at = menu();
    return at === undefined ? null : Menu(h, { key: openingOf(at), props: { at } });
  };

  /** Closes the menu on a press anywhere else, or the window losing the focus, until the returned stop. */
  const closeMenuOutside = (): (() => void) => {
    const close = () => setMenu(undefined);
    const stops = [deps.plugin.listen(window, "pointerdown", close), deps.plugin.listen(window, "blur", close)];
    return () => {
      for (const stop of stops) stop();
    };
  };

  const StatusBar = view<{ readonly records: readonly LedgerRecord[]; readonly visible: readonly LedgerRecord[]; readonly now: number }>(
    "TrajectoryStatusBar",
    (h, props) => {
      const stats = ledgerStats(props.visible, props.now);
      const r = range();
      return h.div
        .class("dt-status")
        .attr("role", "status")
        .children(
          h.span(`${props.visible.length} / ${props.records.length} records`),
          h.span(`${stats.requests} requests`),
          h.span(`${stats.tools} tool calls`),
          stats.errors > 0 ? h.span.class("trj-error").children(`${stats.errors} errors`) : null,
          h.span
            .attr("data-tip", "Input tokens (including cache) / output tokens")
            .children(`${formatTokens(stats.input)} / ${formatTokens(stats.output)} tokens`),
          stats.cost > 0 ? h.span(formatCost(stats.cost)) : null,
          h.span.attr("data-tip", "Time the agent was working, summed over turns").children(`Active: ${formatDuration(stats.active)}`),
          r === undefined ? null : h.span.class("trj-accent").children(`Range: ${formatDuration(r.to - r.from)}`),
        );
    },
  );

  return { Table, ContextMenu, closeMenuOutside, StatusBar };
}
