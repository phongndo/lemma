import { Contained, currentSlots, get, local, set, view } from "@lemma/web";
import type { Slot, SlotItem, SlotsService } from "@lemma/web";
import type { MenuAction } from "./index.ts";

/**
 * What `item` threw as another plugin called it: the fault of the plugin that added it (`slots.fail`), which leaves its
 * slot. Reported after the draw under way, as `Contained` reports a throw, since the item leaving changes what the
 * slot's readers draw.
 */
const failLater = (slots: Pick<SlotsService, "fail"> | undefined, slot: Slot<any>, item: SlotItem<any>, error: unknown) =>
  queueMicrotask(() => {
    if (slots === undefined) console.error(`lemma web: an item of ${slot.name} failed`, error);
    else slots.fail(slot, item, error);
  });

/**
 * The items of `slot` that apply to `subject`, in order: those whose `when` holds. One whose `when` throws is the fault
 * of the plugin that added it (`slots.fail`), and is left out, so the menu shows the rest. Read it as a view draws.
 */
export const menuActions = <Subject, Control>(
  slots: Pick<SlotsService, "list" | "fail">,
  slot: Slot<MenuAction<Subject, Control>>,
  subject: Subject,
): readonly SlotItem<MenuAction<Subject, Control>>[] =>
  slots.list(slot).filter((action) => {
    try {
      return action.when?.(subject) ?? true;
    } catch (error) {
      failLater(slots, slot, action, error);
      return false;
    }
  });

/**
 * Runs `action` on `subject`: what it throws, or what the promise it returns rejects with, is the fault of the plugin
 * that added it (`slots.fail`), not of the menu that ran it.
 */
const runAction = (slot: Slot<any>, action: MenuAction<unknown, unknown>, subject: unknown, control: unknown) => {
  const fail = (error: unknown) => currentSlots()?.fail(slot, action as unknown as SlotItem<unknown>, error);
  try {
    const result: unknown = action.run(subject, control);
    if (typeof (result as PromiseLike<unknown> | undefined)?.then === "function") (result as PromiseLike<unknown>).then(undefined, fail);
  } catch (error) {
    fail(error);
  }
};

export interface ActionMenuProps<Subject, Control> {
  readonly subject: Subject;
  readonly control: Control;
  /** The slot the actions are items of, so one that throws (its icon, its label, its run) is named. */
  readonly slot: Slot<any>;
  readonly actions: readonly MenuAction<Subject, Control>[];
  readonly close: () => void;
}

/**
 * A menu's items for one subject, as `menu-item` buttons grouped by `section`.
 * An item with a `confirm` text arms on the first pick, showing the text
 * (`data-armed`, which the foundation draws as a danger button, as
 * `ConfirmDelete` in `@lemma/look` asks), and runs on the second. Draw it inside
 * a popover (`ActionMenu(h, { props })`); `close` closes it. An item whose
 * `label`, `confirm`, or `run` throws is the fault of the plugin that added it
 * (`slots.fail`): it leaves the menu, and the rest stay.
 */
export const ActionMenu = view<ActionMenuProps<any, any>>("ActionMenu", (h, props, model) => {
  const armed = local<MenuAction<unknown, unknown> | undefined>(model, "armed", undefined);
  const shown = props.actions.flatMap((action) => {
    try {
      return [{ action, confirm: action.confirm?.(props.subject), label: action.label(props.subject) }];
    } catch (error) {
      failLater(currentSlots(), props.slot, action as unknown as SlotItem<unknown>, error);
      return [];
    }
  });
  return shown.flatMap(({ action, confirm, label }, index) => {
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
          runAction(props.slot, action, props.subject, props.control);
          return undefined;
        })
        .children(
          action.icon === undefined ? null : Contained(h, { slot: props.slot, item: action as unknown as SlotItem<unknown>, component: action.icon }),
          h.span.class("menu-label").children(isArmed ? confirm : label),
        ),
    ];
  });
});
