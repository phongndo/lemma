import { latest, ref, view } from "@lemma/web";
import { radioGroupKey } from "@lemma/web/keys";
import type { SegmentedProps, SettingRowProps } from "@lemma/look";

/** A setting's name and explanation, with its control on the right. */
export const SettingRow = view<SettingRowProps>("SettingRow", (h, props) =>
  h.div
    .class("setting-row")
    .children(
      h.div
        .class("setting-text")
        .children(
          h.div.class("setting-title").children(props.title),
          props.description === undefined ? null : h.div.class("setting-desc").children(props.description),
        ),
      h.div.class("setting-control").children(props.children),
    ),
);

/** The checked option's place, or the first while none is. */
const checkedOf = (props: SegmentedProps) =>
  Math.max(
    0,
    props.options.findIndex((option) => option.value === props.value),
  );

/**
 * A choice of a few options shown side by side: one Tab stop (the checked option, or the first while none is), whose
 * arrow keys, Home, and End move the choice. A key steps from the option focused, not the value, which a choice saved
 * elsewhere (the host's config) brings back only later.
 */
export const Segmented = view<SegmentedProps>("Segmented", (h, props, model) => {
  const now = latest(model, "props", props);
  const checked = checkedOf(props);
  return h.div
    .class("segmented")
    .attrs({ role: "radiogroup", "aria-label": props.label })
    .onMount(
      ref<HTMLDivElement>((group) => {
        // A native listener: the radio keys read the focused option and prevent the page's scroll.
        const keydown = (event: KeyboardEvent) => {
          const current = now();
          const next = radioGroupKey(event as KeyboardEvent & { readonly currentTarget: Element }, checkedOf(current));
          if (next !== undefined) current.onChange(current.options[next]!.value);
        };
        group.addEventListener("keydown", keydown);
        return () => group.removeEventListener("keydown", keydown);
      }),
    )
    .children(
      props.options.map((option, index) =>
        h.button
          .key(option.value)
          .attrs({ type: "button", role: "radio", "aria-checked": String(props.value === option.value), tabindex: index === checked ? "0" : "-1" })
          .on("click", () => (props.onChange(option.value), undefined))
          .children(option.label),
      ),
    );
});
