import { view } from "@lemma/web";
import type { ToggleProps } from "@lemma/look";

/** An on/off switch. A disabled one keeps showing its value; explain why in a `data-tip` on a wrapper. */
export const Toggle = view<ToggleProps>("Toggle", (h, props) =>
  h.button
    .class("switch")
    .attrs({ type: "button", role: "switch", "aria-label": props.label, "aria-checked": String(props.checked) })
    .disabled(props.disabled === true)
    .on("click", () => (props.onChange(!props.checked), undefined)),
);
