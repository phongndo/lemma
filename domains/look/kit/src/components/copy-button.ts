import { get, local, peek, ref, set, view } from "@lemma/web";
import { copyText } from "@lemma/web/clipboard";
import type { CopyButtonProps } from "@lemma/look";
import { CheckIcon, Icon, XIcon } from "@lemma/look";

/** An icon button that copies its text, then shows for a moment whether that worked. */
export const CopyButton = view<CopyButtonProps>("CopyButton", (h, props, model) => {
  const copied = local<boolean | undefined>(model, "copied", undefined);
  const timer = local<{ id?: ReturnType<typeof setTimeout> }>(model, "timer", () => ({}));
  const copy = () =>
    void copyText(props.text).then((ok) => {
      set(copied, ok);
      const held = peek(timer);
      clearTimeout(held.id);
      held.id = setTimeout(() => set(copied, undefined), 1500);
    });
  const shown = get(copied);
  return (
    h.button
      .class(`icon-button ${props.class ?? ""}`)
      .attrs({
        type: "button",
        "aria-label": props.label,
        "data-tip": shown === undefined ? props.label : shown ? "Copied" : "Copy failed",
      })
      .on("click", () => (copy(), undefined))
      // The timer ends with the button.
      .onMount(ref(() => () => clearTimeout(peek(timer).id)))
      .children(shown === undefined ? Icon(h, { name: props.icon ?? "copy" }) : shown ? CheckIcon(h) : XIcon(h))
  );
});
