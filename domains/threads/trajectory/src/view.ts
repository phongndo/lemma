import { createLedgerProjector, createTrajectoryProjector, ledgerSpans, parseLedgerFilter } from "@lemma/sessions";
import type { LedgerRecord } from "@lemma/sessions";
import { currentOwner, effect, get, memo, on, owned, ref, root, runWithOwner, set, stateOf, view } from "@lemma/web";
import { stepFor } from "@lemma/web/keys";
import { createNow } from "@lemma/web/now";
import { timeScale } from "./scale.ts";
import { createDetails } from "./details.ts";
import { createView } from "./state.ts";
import type { TrajectoryDeps } from "./state.ts";
import { createTable, narrowLevel } from "./table.ts";
import { createTimeline } from "./timeline.ts";
import { createToolbar } from "./toolbar.ts";

/**
 * The Trajectory view, modeled on Chrome DevTools' Network panel and on
 * DeepSeek Harness's trajectory: a filter toolbar, a zoomable three-lane
 * overview, a sortable table with a waterfall column, a details panel with
 * tabs, a context menu, and a status bar. Everything is projected from the
 * session log (`trajectory` → `ledger`), as it grows while the view is drawn:
 * what an event appended leaves alone keeps its records, and so its rows. One
 * per tab: its filter, selection, and scroll are that tab's.
 */
export function createTrajectory(deps: TrajectoryDeps) {
  const shared = createView(deps);
  const {
    selection,
    tab,
    setCollapsed,
    query,
    setQuery,
    typeFilter,
    setTypeFilter,
    sort,
    setRange,
    setZoom,
    menu,
    setMenu,
    stuck,
    stick,
    follow,
    select,
    typeMatches,
    refs,
    rowElements,
  } = shared;
  const { Toolbar } = createToolbar(shared);
  const { Overview } = createTimeline(shared);
  const { Table, ContextMenu, closeMenuOutside, StatusBar } = createTable(shared);
  const { Details } = createDetails(shared);
  /** The thread it last showed: its state is that thread's. */
  let shownFor: string | undefined;
  /** The plugin's: a throw in what the view follows while drawn is its fault. */
  const owner = currentOwner();
  /**
   * A change is drawn a task after the state that made it, so `follow` alone would go to the end of the rows drawn
   * before it. Asked to follow what is about to change, the view also goes to the end once that change is drawn.
   */
  let followDrawn = false;
  const followChange = () => {
    followDrawn = true;
    follow();
  };

  /**
   * What the view works out from the branch while it is drawn: its own, so what it holds of a branch goes with it when
   * it is not shown, as a long thread's may be large.
   */
  const derive = () => {
    const projectTrajectory = createTrajectoryProjector();
    const ledger = createLedgerProjector();
    const records = memo(() => ledger(projectTrajectory(deps.threads.branch())));
    // Running bars grow while a turn runs.
    const now = createNow(500, deps.threads.busy);
    const allSpans = memo(() => ledgerSpans(records()));
    const spanById = memo(() => new Map(allSpans().map((span) => [span.record.id, span])));
    const scale = memo(() => timeScale(allSpans(), now()));
    const matchesQuery = memo(() => parseLedgerFilter(query()));
    const matches = (record: LedgerRecord) => typeMatches(record) && matchesQuery()(record);
    const visible = memo(() => records().filter(matches));
    // The room the table has decides which of its columns fit (`Table`'s `level`). It is measured before the table is
    // first laid out, and again when the scroller's border box changes: only the pane's layout sets that, where the
    // scrollbars a change of the columns adds or takes away would change the content box in the frame it was observed.
    const width = stateOf(currentOwner()!, Infinity);
    const setWidth = (next: number) => set(width, next);
    const level = memo(() => narrowLevel(get(width)));
    return { records, now, allSpans, spanById, scale, matches, visible, setWidth, level };
  };

  /**
   * What follows the view's state while it is drawn, started once its element is placed: the thread it shows, the rows
   * to follow, and the selection a filter leaves out.
   */
  const follows = (visible: () => readonly LedgerRecord[]) => {
    effect(
      on(
        () => deps.threads.activeId(),
        (id) => {
          // Drawn again over the thread it last showed (its tab shown again), it is as it was, where it was scrolled to.
          if (id === shownFor) {
            if (stuck() && sort().key === "time") followChange();
            else queueMicrotask(() => refs.scroller?.scrollTo({ top: stick.lastTop() }));
            return;
          }
          shownFor = id;
          select(undefined);
          setRange(undefined);
          setQuery("");
          setZoom({ start: 0, end: 1 });
          setCollapsed(new Set<string>());
          setMenu(undefined);
          if (sort().key === "time") followChange();
        },
      ),
    );
    // In time order the newest row is the one to watch, so the table opens at its end and follows new rows there
    // (a filter's change too), until the reader scrolls up. Another order has no "newest end" to follow.
    effect(
      on(visible, () => {
        if (stuck() && sort().key === "time") followChange();
      }),
    );
    // A record a change of the filter leaves out leaves the details too, rather than showing what the table no longer
    // does. One picked on the overview, where every record shows, stays until the filter next changes.
    effect(
      on(
        () => [query(), typeFilter()] as const,
        () => {
          const s = selection();
          if (s?.type === "record" && !visible().some((record) => record.id === s.id)) select(undefined);
        },
        { defer: true },
      ),
    );
    effect(
      on(
        () => sort().key,
        (key) => {
          if (key === "time") followChange();
        },
        { defer: true },
      ),
    );
  };

  /** DevTools keys: arrows move the selection, Escape closes the panel (or the menu), "/" and Ctrl/Cmd+F focus the filter. */
  const keysOf = (root: HTMLElement) => (event: KeyboardEvent) => {
    const typing = event.target instanceof HTMLInputElement;
    if ((event.key === "/" && !typing) || (event.key === "f" && (event.ctrlKey || event.metaKey))) {
      event.preventDefault();
      refs.filterInput?.focus();
      return;
    }
    if (event.key === "Escape") {
      // Handled here when it closes something; otherwise it is the app's (stopping a turn, say).
      if (menu() !== undefined) setMenu(undefined);
      else if (typing && query() !== "") setQuery("");
      else if (selection() !== undefined) {
        const s = selection()!;
        const inDetails = event.target instanceof Element && event.target.closest(".trj-details") !== null;
        select(undefined);
        // The details go, and the focus in them goes back to the row they showed (or the view), not to the page.
        if (inDetails) ((s.type === "record" ? rowElements.get(s.id) : undefined) ?? root).focus({ preventScroll: true });
      } else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // The details keep their own keys (a text's selection), but on their tabs, whose ← and → are theirs, ↑ and ↓ still
    // move the selection, as they do from the table.
    if (typing || !(event.target instanceof Element)) return;
    const onTab = event.target.matches('[role="tab"]') && event.target.closest(".trj-details") !== null;
    if (event.target.closest(".trj-details") !== null && !onTab) return;
    // Enter or Space on a row opens its details, as a click does.
    if ((event.key === "Enter" || event.key === " ") && event.target instanceof HTMLTableRowElement && event.target.dataset.record !== undefined) {
      event.preventDefault();
      select({ type: "record", id: event.target.dataset.record });
      return;
    }
    if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const rows = [...root.querySelectorAll<HTMLTableRowElement>("tbody tr[data-record]")];
    const s = selection();
    const current = rows.findIndex((row) => s?.type === "record" && row.dataset.record === s.id);
    const next = rows[stepFor(event.key, current, rows.length)!];
    if (next === undefined) return;
    select({ type: "record", id: next.dataset.record! }, tab());
    // The focus goes with the selection, so its ring is not left on the row clicked; from a details tab it goes to the
    // tab shown for the next record, its tabs drawn anew, which takes it once it is drawn (the row holds it till then).
    if (onTab && next.dataset.record === (s?.type === "record" ? s.id : undefined)) {
      // The same record (the only row): its tabs stay, and so does the focus on the one shown.
      root.querySelector<HTMLElement>('.trj-details [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
      return;
    }
    if (onTab) refs.focusTab = true;
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest" });
  };

  const clearFilter = () => {
    setQuery("");
    setTypeFilter("all");
    refs.filterInput?.focus();
  };

  return view("Trajectory", (h, _props, model) => {
    const { records, now, allSpans, spanById, scale, matches, visible, setWidth, level } = owned(model, "derived", derive);
    return h.div
      .class("trj", "dt-scope")
      .attr("tabindex", "-1")
      .onMount(
        ref<HTMLDivElement>((root) => {
          const keydown = keysOf(root);
          root.addEventListener("keydown", keydown);
          const stopMenu = closeMenuOutside();
          return () => {
            root.removeEventListener("keydown", keydown);
            stopMenu();
          };
        }),
      )
      .children(
        Toolbar(h, { props: {} }),
        Overview(h, { props: { ledgerSpans: allSpans(), scale: scale(), now: now(), matches } }),
        h.div.class("trj-body").children(
          h.div
            .class("trj-scroll")
            .on("scroll", () => (stick.onScroll(), undefined))
            .onMount(
              ref<HTMLDivElement>((scroller) => {
                refs.scroller = scroller;
                setWidth(scroller.clientWidth);
                const resized = new ResizeObserver(() => setWidth(scroller.clientWidth));
                resized.observe(scroller, { box: "border-box" });
                // The rows a change to follow added are drawn: the end is theirs (`followChange`).
                const drawn = new MutationObserver(() => {
                  if (!followDrawn) return;
                  followDrawn = false;
                  stick.keep();
                });
                drawn.observe(scroller, { childList: true, subtree: true });
                const stop = runWithOwner(owner, () =>
                  root((dispose) => {
                    follows(visible);
                    return dispose;
                  }),
                );
                return () => {
                  stop();
                  resized.disconnect();
                  drawn.disconnect();
                  if (refs.scroller === scroller) refs.scroller = undefined;
                };
              }),
            )
            .children(
              records().length > 0
                ? [
                    Table(h, {
                      props: {
                        records: records(),
                        visible: visible(),
                        scale: scale(),
                        ledgerSpans: spanById(),
                        now: now(),
                        compact: selection() !== undefined,
                        level: level(),
                      },
                    }),
                    visible().length === 0
                      ? h.div.class("trj-empty", "trj-no-match").children(
                          h.p("No records match the filter."),
                          h.button
                            .class("dt-chip")
                            .on("click", () => (clearFilter(), undefined))
                            .children("Clear filter"),
                        )
                      : null,
                  ]
                : h.p.class("trj-empty").children(deps.threads.blank() ? "Start a chat to see its trajectory." : "No records on this branch yet."),
            ),
          // Drawn while something is selected: a component drawing nothing still leaves an element.
          selection() === undefined ? null : Details(h, { props: { records: records() } }),
        ),
        StatusBar(h, { props: { records: records(), visible: visible(), now: now() } }),
        ContextMenu(h),
      );
  });
}
