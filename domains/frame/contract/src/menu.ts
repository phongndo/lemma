import { Contained, get, local, set, view } from "@lemma/web";
import type { Slot, SlotItem } from "@lemma/web";
import type { MenuAction } from "./index.ts";

export interface ActionMenuProps<Subject, Control> {
  readonly subject: Subject;
  readonly control: Control;
  /** The slot the actions are items of, so one whose icon throws is named. */
  readonly slot: Slot<any>;
  readonly actions: readonly MenuAction<Subject, Control>[];
  readonly close: () => void;
}

/**
 * A menu's items for one subject, as `menu-item` buttons grouped by `section`.
 * An item with a `confirm` text arms on the first pick, showing the text
 * (`data-armed`, which the foundation draws as a danger button, as
 * `ConfirmDelete` in `@lemma/look` asks), and runs on the second. Draw it inside
 * a popover (`ActionMenu(h, { props })`); `close` closes it.
 */
export const ActionMenu = view<ActionMenuProps<any, any>>("ActionMenu", (h, props, model) => {
  const armed = local<MenuAction<unknown, unknown> | undefined>(model, "armed", undefined);
  return props.actions.flatMap((action, index) => {
    const confirm = action.confirm?.(props.subject);
    const isArmed = get(armed) === action;
    return [
      action.section === true && index > 0 ? h.div.key(`sep-${index}`).class("menu-sep").attr("role", "separator") : null,
      h.button
        .key(`item-${index}`)
        .class("menu-item", action.danger === true && "menu-danger")
        .attrs({ role: "menuitem", "data-armed": isArmed ? "" : undefined })
        .on("click", () => {
          if (confirm !== undefined && !isArmed) {
            set(armed, () => action);
            return undefined;
          }
          props.close();
          action.run(props.subject, props.control);
          return undefined;
        })
        .children(
          action.icon === undefined ? null : Contained(h, { slot: props.slot, item: action as unknown as SlotItem<unknown>, component: action.icon }),
          h.span.class("menu-label").children(isArmed ? confirm : action.label(props.subject)),
        ),
    ];
  });
});
