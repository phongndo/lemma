import { formatDuration } from "@lemma/client/format";
import { Chips, FilterField } from "@lemma/devtools/web";
import { XIcon } from "@lemma/look";
import { view } from "@lemma/web";
import type { View, TypeFilter } from "./state.ts";

/** The filter toolbar: the search, the kinds of record, and the timeline's options. */
export function createToolbar(shared: View) {
  const {
    equalDurations,
    setEqualDurations,
    groupTurns,
    setGroupTurns,
    typeFilter,
    setTypeFilter,
    query,
    setQuery,
    sort,
    range,
    setRange,
    zoom,
    setZoom,
    stuck,
    follow,
    refs,
  } = shared;

  const TYPES: readonly { id: TypeFilter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "user", label: "User" },
    { id: "assistant", label: "Model" },
    { id: "tool", label: "Tool" },
    { id: "system", label: "System" },
    { id: "error", label: "Errors" },
  ];

  const Toolbar = view("TrajectoryToolbar", (h) => {
    const r = range();
    return h.div
      .class("dt-toolbar")
      .attrs({ role: "toolbar", "aria-label": "Trajectory toolbar" })
      .children(
        FilterField(h, {
          props: {
            ref: (el) => (refs.filterInput = el),
            type: "search",
            label: "Filter trajectory",
            placeholder: "Filter  (is:error  tool:bash  turn:2  -text)",
            value: query(),
            onInput: setQuery,
            children: h.svg
              .class("icon")
              .attrs({ width: "12", height: "12", viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "aria-hidden": "true" })
              .children(h.path.attr("d", "M2 3h12l-4.5 5.5V13l-3 1.5V8.5z")),
          },
        }),
        h.span.class("dt-sep"),
        Chips(h, { props: { options: TYPES, value: typeFilter(), onChange: setTypeFilter } }),
        h.span.class("dt-sep"),
        h.label
          .class("dt-check")
          .attr("data-tip", "Group rows under their turn")
          .children(
            h.input
              .attr("type", "checkbox")
              .prop("checked", groupTurns())
              .on("change", ({ checked }) => (setGroupTurns(checked), undefined)),
            "Group by turn",
          ),
        h.label
          .class("dt-check")
          .attr("data-tip", "Every record gets the same width in the overview and waterfall")
          .children(
            h.input
              .attr("type", "checkbox")
              .prop("checked", equalDurations())
              .on("change", ({ checked }) => (setEqualDurations(checked), undefined)),
            "Equal widths",
          ),
        zoom().start > 0 || zoom().end < 1
          ? h.button
              .class("dt-chip", "trj-accent")
              .attr("data-tip", "Show the whole thread (or double-click the overview)")
              .on("click", () => (setZoom({ start: 0, end: 1 }), undefined))
              .children("Reset zoom")
          : null,
        r === undefined
          ? null
          : h.button
              .class("dt-chip", "trj-accent")
              .attr("data-tip", "Clear the selected time range")
              .on("click", () => (setRange(undefined), undefined))
              .children(`${formatDuration(r.to - r.from)} range `, XIcon(h)),
        !stuck() && sort().key === "time" ? h.span.class("dt-sep") : null,
        !stuck() && sort().key === "time"
          ? h.button
              .class("dt-chip")
              .attr("data-tip", "Show the newest record and keep it in view")
              .on("click", () => (follow(), undefined))
              .children("↓ Follow")
          : null,
      );
  });

  return { Toolbar };
}
