import { get, latest, local, peek, ref, set, view } from "@lemma/web";
import { CheckIcon, CONFIRM_DELETE, Icon, TrashIcon } from "@lemma/look";
import type { ConfirmDeleteProps, MenuItemProps } from "@lemma/look";

/**
 * `MenuItemPart`: a `.menu-item` row, `.menu-danger` when it destroys. Its icon, or its checkmark when it is a choice,
 * goes in a `.menu-check` before the label, and its hint in a `.menu-hint` after it.
 */
export const MenuItem = view<MenuItemProps>("MenuItem", (h, props) =>
  h.button
    .class("menu-item", props.danger === true && "menu-danger")
    .attrs({
      role: props.checked === undefined ? "menuitem" : "menuitemradio",
      "aria-checked": props.checked === undefined ? undefined : String(props.checked),
      "data-tip": props.tip,
    })
    .on("click", () => {
      props.close();
      props.run();
      return undefined;
    })
    .children(
      props.checked !== undefined || props.icon !== undefined
        ? h.span.class("menu-check").children(props.checked ? CheckIcon(h) : props.icon !== undefined ? Icon(h, { name: props.icon }) : null)
        : null,
      h.span.class("menu-label").children(props.label),
      props.hint ? h.span.class("menu-hint").children(props.hint) : null,
    ),
);

/**
 * `ConfirmDeletePart`: a quiet trash button, filled in the error color at the same size once armed. A mouse leaving it
 * disarms it; a touch leaves at every tap's end, before its click, so only a mouse does.
 */
export const ConfirmDelete = view<ConfirmDeleteProps>("ConfirmDelete", (h, props, model) => {
  const armed = local(model, "armed", false);
  const button = local<{ element?: HTMLButtonElement }>(model, "button", () => ({}));
  const now = latest(model, "props", props);
  const arm = (next: boolean) => {
    if (peek(armed) === next) return;
    set(armed, next);
    now().onArmed?.(next);
  };
  const isArmed = get(armed);
  return h.button
    .class("icon-button confirm-delete")
    .attrs({
      type: "button",
      "aria-label": isArmed ? `${CONFIRM_DELETE}: ${props.label}` : props.label,
      "aria-disabled": String(props.blocked !== undefined),
      "data-armed": isArmed ? "" : undefined,
      "data-tip": props.blocked ?? (isArmed ? CONFIRM_DELETE : (props.tip ?? "Delete")),
    })
    .on("blur", () => (arm(false), undefined))
    .on("click", () => {
      if (props.blocked !== undefined) return undefined;
      if (!peek(armed)) {
        arm(true);
        peek(button).element?.focus();
        return undefined;
      }
      arm(false);
      props.onConfirm();
      return undefined;
    })
    .onMount(
      ref<HTMLButtonElement>((element) => {
        peek(button).element = element;
        const pointerleave = (event: PointerEvent) => {
          if (event.pointerType === "mouse") arm(false);
        };
        // Escape takes back the question, before it reaches what else Escape does (closing settings).
        const keydown = (event: KeyboardEvent) => {
          if (event.key !== "Escape" || !peek(armed)) return;
          event.preventDefault();
          arm(false);
        };
        element.addEventListener("pointerleave", pointerleave);
        element.addEventListener("keydown", keydown);
        return () => {
          element.removeEventListener("pointerleave", pointerleave);
          element.removeEventListener("keydown", keydown);
        };
      }),
    )
    .children(TrashIcon(h));
});
