import { formatDuration } from "@lemma/client/format";
import { RECORD_KIND_LABEL, recordWithin } from "@lemma/sessions";
import type { AssistantRecord, LedgerRecord, LedgerSpan, ToolRecord } from "@lemma/sessions";
import { get, latest, local, owned, peek, ref, set, view, watch } from "@lemma/web";
import { panned, place, ticks, ttftPercent } from "./scale.ts";
import type { Scale } from "./scale.ts";
import { clockTime } from "@lemma/web/format";
import type { View } from "./state.ts";

export interface OverviewProps {
  readonly ledgerSpans: readonly LedgerSpan[];
  readonly scale: Scale;
  readonly now: number;
  readonly matches: (record: LedgerRecord) => boolean;
}

/**
 * The span the pointer is over on the overview, at `x` px along its track, for the thread then shown. It names the
 * span by its record's id, so the tooltip says what that record is now (a running span ends), and the thread, so it
 * says nothing of another thread's span with the same id.
 */
export type Hover = { readonly _tag: "None" } | { readonly _tag: "Over"; readonly thread: string | undefined; readonly spanId: string; readonly x: number };

export type HoverEvent =
  | { readonly _tag: "Entered"; readonly thread: string | undefined; readonly spanId: string; readonly x: number }
  | { readonly _tag: "Left"; readonly spanId: string }
  | { readonly _tag: "ThreadShown" };

export const NO_HOVER: Hover = { _tag: "None" };

/** The hover after `event`: a span's leaving ends only its own hover (another's entered first is kept). */
export const hoverAfter = (hover: Hover, event: HoverEvent): Hover => {
  switch (event._tag) {
    case "Entered":
      return { _tag: "Over", thread: event.thread, spanId: event.spanId, x: event.x };
    case "Left":
      return hover._tag === "Over" && hover.spanId === event.spanId ? NO_HOVER : hover;
    case "ThreadShown":
      return NO_HOVER;
  }
};

/** The span `hover` is over among `spans`, as it is now, while `thread` is the one it was over. */
export const hoveredSpan = (hover: Hover, thread: string | undefined, spans: readonly LedgerSpan[]): LedgerSpan | undefined =>
  hover._tag === "Over" && hover.thread === thread ? spans.find((span) => span.record.id === hover.spanId) : undefined;

/** The overview: three lanes of spans over the session's active time, zoomed with the wheel and ranged by dragging. */
export function createTimeline(shared: View) {
  const { selection, equalDurations, range, setRange, zoom, setZoom, select, wheelZoom, rowElements } = shared;

  const LANE_TOP = 18;

  /**
   * The track's wheel, presses, and drags need the DOM event (to cancel it, to capture the pointer), so they are native
   * listeners on it, reading the latest draw's props. A press on a span with the main button is the span's (a click
   * that selects it), not the start of a range.
   */
  const Overview = view<OverviewProps>("TrajectoryOverview", (h, props, model) => {
    const now = latest(model, "props", props);
    const width = local(model, "width", 600);
    const hover = local<Hover>(model, "hover", NO_HOVER);
    const moveHover = (event: HoverEvent) => set(hover, hoverAfter(peek(hover), event));
    // Another thread shown, its spans replace these under a pointer that never left: what it was over is gone.
    owned(model, "hover", () => watch(shared.deps.threads.activeId, () => moveHover({ _tag: "ThreadShown" }), { defer: true }));
    const drag = local<{ from: number; to: number } | undefined>(model, "drag", undefined);
    const pan = local<{ x: number; start: number; end: number } | undefined>(model, "pan", undefined);
    const track = local<HTMLDivElement | undefined>(model, "track", undefined);

    const order = new Map(props.ledgerSpans.map((span, index) => [span, index]));
    const fractionOf = (span: LedgerSpan, end: boolean) => {
      if (equalDurations()) return (order.get(span)! + (end ? 0.8 : 0)) / Math.max(1, props.ledgerSpans.length);
      return props.scale.fraction(end ? (span.end ?? props.now) : span.start);
    };
    const x = (f: number) => place(f, zoom(), get(width));
    // Ruler: ticks every "nice" amount of active time across the visible slice.
    const rulerTicks =
      equalDurations() || props.scale.empty
        ? []
        : ticks(zoom(), props.scale.msPerFraction, get(width)).map((tick) => ({ left: x(tick.at), label: formatDuration(tick.ms) }));
    const shownRange = equalDurations() ? undefined : (get(drag) ?? range());
    const shownHover = get(hover);
    const hovered = hoveredSpan(shownHover, shared.deps.threads.activeId(), props.ledgerSpans);
    const tip = hovered === undefined || shownHover._tag !== "Over" ? undefined : { span: hovered, x: shownHover.x };

    const attach = (element: HTMLDivElement) => {
      set(track, element);
      const observer = new ResizeObserver(([entry]) => {
        if (entry) set(width, entry.contentRect.width);
      });
      observer.observe(element);
      const at = (clientX: number) => {
        const current = now();
        const box = element.getBoundingClientRect();
        const z = zoom();
        const f = z.start + ((clientX - box.left) / box.width) * (z.end - z.start);
        return current.scale.timeAt(f);
      };
      const xOf = (f: number) => place(f, zoom(), peek(width));
      const wheel = (event: WheelEvent) => wheelZoom(event, element.getBoundingClientRect());
      const pointerDown = (event: PointerEvent) => {
        if (event.button === 2) {
          set(pan, { x: event.clientX, ...zoom() });
          element.setPointerCapture(event.pointerId);
          return;
        }
        if (event.button === 0 && event.target instanceof Element && event.target.closest(".trj-span") !== null) return;
        if (event.button !== 0 || equalDurations()) return;
        const start = at(event.clientX);
        set(drag, { from: start, to: start });
        element.setPointerCapture(event.pointerId);
      };
      const pointerMove = (event: PointerEvent) => {
        const panning = peek(pan);
        if (panning !== undefined) {
          setZoom(panned(panning, -(event.clientX - panning.x) / peek(width)));
          return;
        }
        const current = peek(drag);
        if (current !== undefined) set(drag, { from: current.from, to: at(event.clientX) });
      };
      const pointerUp = (event: PointerEvent) => {
        const panning = peek(pan);
        set(pan, undefined);
        if (panning !== undefined) {
          if (Math.abs(event.clientX - panning.x) < 3) setRange(undefined);
          return;
        }
        const current = peek(drag);
        set(drag, undefined);
        if (current === undefined) return;
        const from = Math.min(current.from, current.to);
        const to = Math.max(current.from, current.to);
        const { scale } = now();
        if (Math.abs(xOf(scale.fraction(to)) - xOf(scale.fraction(from))) < 4) setRange(undefined);
        else setRange({ from, to });
      };
      const contextMenu = (event: MouseEvent) => event.preventDefault();
      element.addEventListener("wheel", wheel);
      element.addEventListener("pointerdown", pointerDown);
      element.addEventListener("pointermove", pointerMove);
      element.addEventListener("pointerup", pointerUp);
      element.addEventListener("contextmenu", contextMenu);
      return () => {
        observer.disconnect();
        element.removeEventListener("wheel", wheel);
        element.removeEventListener("pointerdown", pointerDown);
        element.removeEventListener("pointermove", pointerMove);
        element.removeEventListener("pointerup", pointerUp);
        element.removeEventListener("contextmenu", contextMenu);
      };
    };

    return h.div
      .class("trj-overview")
      .attrs({ role: "region", "aria-label": "Trajectory overview" })
      .children(
        h.div.class("trj-lane-labels").attr("aria-hidden", "true").children(h.span("in"), h.span("model"), h.span("tools")),
        h.div
          .class("trj-track")
          .attr("data-panning", String(get(pan) !== undefined))
          .on("dblclick", () => (setZoom({ start: 0, end: 1 }), undefined))
          .onMount(ref<HTMLDivElement>(attach))
          .children(
            rulerTicks.flatMap((tick) => [
              h.div.class("trj-tick").style({ left: `${tick.left}px` }),
              h.span
                .class("trj-tick-label")
                .style({ left: `${tick.left + 3}px` })
                .children(tick.label),
            ]),
            equalDurations() ? [] : props.scale.boundaries.map((f) => h.div.class("trj-turn-boundary").style({ left: `${x(f)}px` })),
            props.ledgerSpans.map((span) => {
              const left = x(fractionOf(span, false));
              const right = x(fractionOf(span, true));
              const ttft = ttftPercent(span);
              const s = selection();
              const current = s?.type === "record" && s.id === span.record.id;
              const r = range();
              const outside = r !== undefined && !recordWithin(span.record, span, r.from, r.to, props.now);
              return h.div
                .key(span.record.id)
                .class("trj-span", ttft !== undefined && !equalDurations() && "has-ttft")
                .attrs({
                  "data-kind": span.record.kind,
                  "data-error": String(span.error),
                  "data-current": String(current),
                  "data-dim": String(outside || !props.matches(span.record)),
                  "data-running": String(span.end === undefined),
                  "data-motion": span.end === undefined ? "true" : undefined,
                })
                .style({
                  left: `${left}px`,
                  width: `${Math.max(2, right - left - 1)}px`,
                  top: `${LANE_TOP + span.lane * 11}px`,
                  "--ttft": `${ttft ?? 0}%`,
                })
                .on("mouseenter", ({ x: clientX }) => {
                  const element = peek(track);
                  moveHover({
                    _tag: "Entered",
                    thread: shared.deps.threads.activeId(),
                    spanId: span.record.id,
                    x: clientX - (element?.getBoundingClientRect().left ?? 0),
                  });
                  return undefined;
                })
                .on("mouseleave", () => (moveHover({ _tag: "Left", spanId: span.record.id }), undefined))
                .on("click", () => {
                  select({ type: "record", id: span.record.id });
                  rowElements.get(span.record.id)?.scrollIntoView({ block: "nearest" });
                  return undefined;
                });
            }),
            shownRange === undefined
              ? null
              : (() => {
                  const a = x(props.scale.fraction(Math.min(shownRange.from, shownRange.to)));
                  const b = x(props.scale.fraction(Math.max(shownRange.from, shownRange.to)));
                  return h.div.class("trj-selection").style({ left: `${a}px`, width: `${Math.max(1, b - a)}px` });
                })(),
            tip === undefined
              ? null
              : h.div
                  .class("trj-tip")
                  .attr("role", "tooltip")
                  .style({ left: `${Math.min(Math.max(tip.x, 90), get(width) - 90)}px` })
                  .children(
                    h.strong(
                      tip.span.record.kind === "tool"
                        ? (tip.span.record as ToolRecord).run.call.name
                        : tip.span.record.kind === "assistant"
                          ? `Request #${(tip.span.record as AssistantRecord).requestNumber}`
                          : RECORD_KIND_LABEL[tip.span.record.kind],
                    ),
                    h.span(`${clockTime(tip.span.start)} · ${tip.span.end === undefined ? "running" : formatDuration(tip.span.end - tip.span.start)}`),
                    tip.span.ttft !== undefined && tip.span.end !== undefined
                      ? h.span(`TTFT ${formatDuration(tip.span.ttft)} · decoding ${formatDuration(tip.span.end - tip.span.start - tip.span.ttft)}`)
                      : null,
                  ),
            props.ledgerSpans.length === 0 ? h.div.class("trj-empty-track").children("No timing yet") : null,
          ),
      );
  });

  return { Overview };
}
