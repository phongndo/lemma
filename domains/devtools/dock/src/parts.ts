import type { View } from "@effect/ui";
import type { Content, LiveH } from "@lemma/web";
import { XIcon } from "@lemma/look";

/* The pieces the dock's own panels' details are made of: functions of the caller's `h`, so they draw in its view. */

/** One drawn node: what a helper here returns, so a list of them is a list of children. */
export type Node = View.Content<any, never>;
/** A list of children, one deep. */
export type Nodes = View.Children<any, never>;

/**
 * `items` as one list of children: an element takes a list one deep among its children, and content handed on (a
 * details title, a section's rows) is often a list already. What is left out (`null`, `false`) stays out.
 */
export const all = (...items: readonly unknown[]): Nodes => items.flat(Infinity) as Nodes;

/** A part of a row's details, under its heading; `aside` says more beside the heading. */
export const Section = (h: LiveH, props: { readonly title: string; readonly aside?: Content; readonly children: Content }): Node =>
  h.section
    .class("dt-section")
    .children(all(h.h4(h.span(props.title), props.aside ? h.span.class("dt-section-aside").children(props.aside) : null), props.children));

/** The selected row's details beside its table: its title row, then the rest; `onClose` gives it a close button. */
export const Details = (
  h: LiveH,
  props: { readonly label: string; readonly title: Content; readonly onClose?: () => void; readonly children: Content },
): Node => {
  const close = props.onClose;
  return h.aside
    .class("dt-details dt-side")
    .attr("aria-label", props.label)
    .children(
      h.div.class("dt-details-title").children(
        all(
          props.title,
          close === undefined
            ? null
            : h.button
                .class("dt-close devtools-end")
                .attr("aria-label", "Close details")
                .on("click", () => (close(), undefined))
                .children(XIcon(h)),
        ),
      ),
      h.div.class("dt-side-body").children(all(props.children)),
    );
};
