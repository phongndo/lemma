import { fieldText, latest, ref, textValue, view } from "@lemma/web";
import type { SearchFieldProps } from "@lemma/look";
import { SearchIcon } from "@lemma/look";

/**
 * A page's search: an underlined field with an icon, then the page's own
 * controls (a filter menu, a count). Escape with text in it clears it, and
 * goes no further, so it does not also close the page.
 */
export const SearchField = view<SearchFieldProps>("SearchField", (h, props, model) => {
  const now = latest(model, "props", props);
  return h.div.class("search-field").children(
    h.label.class("search-field-input").children(
      SearchIcon(h),
      h.input
        .attrs({ type: "search", placeholder: props.placeholder, "aria-label": props.label, autocomplete: "off", spellcheck: "false" })
        .prop(textValue, fieldText(props.value))
        .on("input", ({ value }) => (props.onInput(value), undefined))
        .onMount(
          ref<HTMLInputElement>((input) => {
            now().ref?.(input);
            // A native listener: Escape is stopped here, before it reaches what else it does (closing the page).
            const keydown = (event: KeyboardEvent) => {
              const current = now();
              if (event.key === "Escape" && current.value !== "") {
                event.preventDefault();
                event.stopPropagation();
                current.onInput("");
                return;
              }
              current.onKeyDown?.(event);
            };
            input.addEventListener("keydown", keydown);
            return () => input.removeEventListener("keydown", keydown);
          }),
        ),
    ),
    props.children,
  );
});
