import { recordFailed, recordStatus } from "@lemma/sessions";
import type { AssistantRecord, LedgerRecord, LedgerSort } from "@lemma/sessions";
import { wheeled } from "./scale.ts";
import { copyText } from "@lemma/web/clipboard";
import { createStickToBottom } from "@lemma/web/scroll";
import type { ThreadsService } from "@lemma/threads";
import { currentOwner, get, peek, set, state, stateOf } from "@lemma/web";
import type { Accessor, Content, NotifyService, Setter, SlotsService, State, WebPluginContext } from "@lemma/web";

export interface TrajectoryDeps {
  readonly threads: ThreadsService;
  readonly notify: NotifyService;
  readonly slots: SlotsService;
  /** The plugin's handle: what the view's actions and listeners start is the plugin's. */
  readonly plugin: Pick<WebPluginContext<unknown>, "action" | "listen">;
}

export type Selection = { readonly type: "record"; readonly id: string } | { readonly type: "request"; readonly eventId: string };
export type Kind = LedgerRecord["kind"];
export type TypeFilter = "all" | Kind | "error";
export type SortKey = LedgerSort;
/** One drawing, not a list of them: what a list of children holds, since lists of children do not nest. */
export type One = Exclude<Content, readonly unknown[]>;

/**
 * The view's state (selection, filters, zoom) and what its pieces share, one per tab it shows in: its states are the
 * owner it is made under (the tab's), and go when it ends.
 */
export function createView(deps: TrajectoryDeps) {
  const of = currentOwner();
  function signal<T>(): [Accessor<T | undefined>, Setter<T | undefined>];
  function signal<T>(initial: T): [Accessor<T>, Setter<T>];
  function signal<T>(initial?: T): [Accessor<T>, Setter<T>] {
    const made: State<T> = of === undefined ? state(initial as T) : stateOf(of, initial as T);
    return [
      () => get(made),
      (next) => {
        set(made, next);
        return peek(made);
      },
    ];
  }
  /**
   * Elements the pieces set and read: the filter field, and the table's scroller. `focusTab` asks the details' shown
   * tab to take the focus once it is drawn (↑ or ↓ from a tab).
   */
  const refs: { filterInput?: HTMLInputElement | undefined; scroller?: HTMLDivElement | undefined; focusTab?: boolean } = {};
  /** The table's rows by record id, for bringing one into view from the overview. */
  const rowElements = new Map<string, HTMLTableRowElement>();

  const [selection, setSelection] = signal<Selection>();
  const [tab, setTab] = signal<string>();
  const [equalDurations, setEqualDurations] = signal(false);
  const [groupTurns, setGroupTurns] = signal(true);
  const [collapsed, setCollapsed] = signal<ReadonlySet<string>>(new Set());
  const [typeFilter, setTypeFilter] = signal<TypeFilter>("all");
  const [query, setQuery] = signal("");
  const [sort, setSort] = signal<{ key: SortKey; desc: boolean }>({ key: "time", desc: false });
  /** A time range dragged on the overview; rows outside it fade. */
  const [range, setRange] = signal<{ readonly from: number; readonly to: number }>();
  /** The visible slice of the time axis, as fractions of its full width. */
  const [zoom, setZoom] = signal({ start: 0, end: 1 });
  const [menu, setMenu] = signal<{ x: number; y: number; record: LedgerRecord }>();
  /** Whether the table keeps its newest row in view as rows arrive, as a log does; scrolling up stops it. */
  const stick = createStickToBottom(() => refs.scroller);
  /** Brings the newest row into view and keeps it there. */
  const follow = () => stick.follow();

  const select = (next: Selection | undefined, initialTab?: string) => {
    setSelection(next);
    setTab(initialTab);
  };

  const firstLine = (text: string) =>
    text
      .trim()
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? "";
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  const thinkingOf = (record: AssistantRecord) => record.message.content.flatMap((part) => (part.type === "thinking" ? [part.thinking] : [])).join("\n\n");
  const callsOf = (record: AssistantRecord) => record.message.content.flatMap((part) => (part.type === "toolCall" ? [part.name] : []));

  const copy = async (text: string) => {
    if (!(await copyText(text))) deps.notify.report(new Error("The clipboard refused the text"), "Could not copy");
  };

  const statusOf = (record: LedgerRecord) => recordStatus(record, deps.threads.busy());

  const typeMatches = (record: LedgerRecord) => {
    const filter = typeFilter();
    return filter === "all" || (filter === "error" ? recordFailed(record) : record.kind === filter);
  };

  /** Wheel zooms around the pointer; horizontal wheel pans. */
  const wheelZoom = (event: WheelEvent, box: DOMRect) => {
    event.preventDefault();
    setZoom(wheeled(zoom(), event, event.clientX - box.left, box.width));
  };

  return {
    deps,
    refs,
    rowElements,
    selection,
    setSelection,
    tab,
    setTab,
    equalDurations,
    setEqualDurations,
    groupTurns,
    setGroupTurns,
    collapsed,
    setCollapsed,
    typeFilter,
    setTypeFilter,
    query,
    setQuery,
    sort,
    setSort,
    range,
    setRange,
    zoom,
    setZoom,
    menu,
    setMenu,
    stuck: stick.stuck,
    stick,
    follow,
    select,
    firstLine,
    json,
    thinkingOf,
    callsOf,
    copy,
    statusOf,
    typeMatches,
    wheelZoom,
  };
}
export type View = ReturnType<typeof createView>;
