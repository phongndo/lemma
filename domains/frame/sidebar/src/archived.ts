import type { SessionInfo } from "@lemma/sessions";
import { get, local, owned, peek, ref, set, view } from "@lemma/web";
import type { Content, LiveH } from "@lemma/web";
import { loadJson, save } from "@lemma/web/storage";
import { dragEdge } from "@lemma/web/drag";
import { ChevronDownIcon } from "@lemma/look";
import { ARCHIVED_MIN, Heads, LIST_MIN, fitArchivedHeight } from "./list.ts";
import type { Sorter } from "./sortable.ts";

const ARCHIVED_OPEN_KEY = "lemma.frame.sidebar.archived-open";
/** The archived panel's height (px), as dragged and kept: at first, and by a key's step. */
const ARCHIVED_HEIGHT_KEY = "lemma.frame.sidebar.archived-height";
const ARCHIVED_HEIGHT = 220;
const ARCHIVED_STEP = 24;

export interface ArchivedPanelProps {
  /** The archived threads, in order. */
  readonly archived: readonly SessionInfo[];
  readonly activeId: string | undefined;
  /** An archived thread's row, by id: it follows the thread as it changes. */
  readonly row: (h: LiveH, id: string) => Content;
  /** A thread is being dragged: the sections' names show. */
  readonly heads: boolean;
  /** The dragged thread is over the panel: dropping it archives it. */
  readonly target: boolean;
  /** The list's area, which the panel shares with the rows above it. */
  readonly area: () => HTMLElement | undefined;
  /** The list's drag and drop, which a thread dropped on the panel archives in. */
  readonly sorter: Sorter;
}

/** The panel's elements, which its height is measured from. */
interface PanelBag {
  panel: HTMLElement | undefined;
  list: HTMLElement | undefined;
}

/**
 * The archived, in a panel of their own at the foot: it folds, it scrolls, its top edge resizes it, and a thread dropped
 * on it is archived. It is there with none archived too, so its fold stays as it was left rather than reappearing open.
 * Folded, it still shows the open thread when that is archived.
 */
export const ArchivedPanel = view<ArchivedPanelProps>("ArchivedPanel", (h, props, model) => {
  const open = local(model, "open", () => loadJson(ARCHIVED_OPEN_KEY, false, (value): value is boolean => typeof value === "boolean"));
  const toggle = () => {
    set(open, !peek(open));
    save(ARCHIVED_OPEN_KEY, JSON.stringify(peek(open)));
  };
  const isOpen = get(open);
  /** The archived rows shown: all of them while open, scrolling in the panel; the open thread among them always. */
  const rows = isOpen ? props.archived : props.archived.filter((session) => session.id === props.activeId);
  const count = props.archived.length;

  // Its height at most, as its top edge was dragged to, kept; within what leaves the list above room. Holding fewer
  // rows, it is shorter.
  const height = local(model, "height", () => loadJson(ARCHIVED_HEIGHT_KEY, ARCHIVED_HEIGHT, (value): value is number => typeof value === "number"));
  const bag = owned<PanelBag>(model, "bag", () => ({ panel: undefined, list: undefined }));
  /** How tall the panel would be showing every row. */
  const fullHeight = () =>
    bag.panel === undefined || bag.list === undefined
      ? Number.POSITIVE_INFINITY
      : bag.panel.getBoundingClientRect().height - bag.list.clientHeight + bag.list.scrollHeight;
  const area = props.area;
  const fit = (to: number, kept: number) => fitArchivedHeight(to, kept, area()?.clientHeight ?? 600, fullHeight());
  const keep = (to: number) => {
    set(height, to);
    save(ARCHIVED_HEIGHT_KEY, JSON.stringify(to));
  };
  /** How tall the panel shows: its rows', up to the height kept. A drag or a key's step goes from there. */
  const shownHeight = () => bag.panel?.getBoundingClientRect().height ?? peek(height);
  const resize = (event: PointerEvent) => {
    const startY = event.clientY;
    const startHeight = shownHeight();
    const kept = peek(height);
    dragEdge(event, {
      move: (moved) => set(height, fit(startHeight - (moved.clientY - startY), kept)),
      end: () => keep(peek(height)),
    });
  };
  const zone = props.sorter.zone(Heads.archived);

  return (
    h.section
      .class("archived-panel", isOpen && "open", props.target && "target")
      .attr("aria-label", "Archived threads")
      // At most as kept, and short of the list above's room in a shorter window.
      .style(isOpen ? { maxHeight: `min(${Math.max(ARCHIVED_MIN, get(height))}px, calc(100% - ${LIST_MIN}px))` } : {})
      .onMount(
        ref<HTMLElement>((panel) => {
          bag.panel = panel;
          const unzone = zone(panel);
          return () => {
            unzone();
            bag.panel = undefined;
          };
        }),
      )
      .children(
        isOpen
          ? h.div
              .key("edge")
              .class("archived-edge")
              .attrs({
                role: "separator",
                "aria-orientation": "horizontal",
                "aria-label": "Resize archived threads",
                "aria-valuenow": String(get(height)),
                tabindex: "0",
              })
              .on("dblclick", () => (keep(ARCHIVED_HEIGHT), undefined))
              .onMount(
                ref<HTMLElement>((edge) => {
                  const keydown = (event: KeyboardEvent) => {
                    const step = event.key === "ArrowUp" ? ARCHIVED_STEP : event.key === "ArrowDown" ? -ARCHIVED_STEP : 0;
                    if (step === 0) return;
                    event.preventDefault();
                    keep(fit(shownHeight() + step, peek(height)));
                  };
                  edge.addEventListener("pointerdown", resize);
                  edge.addEventListener("keydown", keydown);
                  return () => {
                    edge.removeEventListener("pointerdown", resize);
                    edge.removeEventListener("keydown", keydown);
                  };
                }),
              )
          : null,
        h.button
          .key("head")
          .class("archived-head")
          .attr("aria-expanded", String(isOpen))
          .on("click", () => (toggle(), undefined))
          .children(h.span(isOpen || props.heads || count === 0 ? "Archived" : `Archived (${count})`), h.span.class("archived-rule"), ChevronDownIcon(h)),
        props.heads && (!isOpen || count === 0) ? h.span.key("slot").class("thread-head-slot").children("Drop here to archive") : null,
        isOpen && count === 0 && !props.heads ? h.p.key("empty").class("archived-panel-empty").children("No archived threads") : null,
        h.ul
          .key("rows")
          .class("thread-section archived-rows")
          .onMount(
            ref<HTMLElement>((list) => {
              bag.list = list;
              return () => {
                bag.list = undefined;
              };
            }),
          )
          .children(rows.map((session) => h.li.key(session.id).attr("data-section", "archived").children(props.row(h, session.id)))),
      )
  );
});
