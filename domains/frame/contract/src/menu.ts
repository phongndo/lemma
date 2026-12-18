import { Contained, currentSlots, get, local, set, view } from "@lemma/web";
import type { Slot, SlotItem, SlotsService } from "@lemma/web";
import type { MenuAction } from "./index.ts";

/**
 * Reports what `item` threw as another plugin used it: the fault of the plugin that added it (`slots.fail`), which
 * leaves its slot. It is reported after the draw under way, as `Contained` reports a throw, since the item leaving
 * changes what the slot's readers draw. With no slots, it is logged.
 */
export const failItem = <T>(slots: Pick<SlotsService, "fail"> | undefined, slot: Slot<T>, item: SlotItem<T>, error: unknown): void =>
  queueMicrotask(() => {
    if (slots === undefined) console.error(`lemma web: an item of ${slot.name} failed`, error);
    else slots.fail(slot, item, error);
  });

/**
 * The items of `slot` for which `holds` is true, in order. One for which `holds` throws (calling the item's `when`) is
 * the fault of the plugin that added it (`failItem`), and is left out, so the rest show. Read it as a view draws.
 */
export const itemsWhere = <T>(slots: Pick<SlotsService, "list" | "fail">, slot: Slot<T>, holds: (item: SlotItem<T>) => boolean): readonly SlotItem<T>[] =>
  slots.list(slot).filter((item) => {
    try {
      return holds(item);
    } catch (error) {
      failItem(slots, slot, item, error);
      return false;
    }
  });

/** The items of `slot` that apply to `subject`, in order: those whose `when` holds (`itemsWhere`). */
export const menuActions = <Subject, Control>(
  slots: Pick<SlotsService, "list" | "fail">,
  slot: Slot<MenuAction<Subject, Control>>,
  subject: Subject,
): readonly SlotItem<MenuAction<Subject, Control>>[] => itemsWhere(slots, slot, (action) => action.when?.(subject) ?? true);

/**
 * Calls `run`, which runs `item` of `slot` for another plugin (its `run`, a handler it gave). What `run` throws, or
 * what the promise it returns rejects with, is the fault of the plugin that added the item (`failItem`), not of the
 * plugin that ran it.
 */
export const runItem = <T>(slots: Pick<SlotsService, "fail"> | undefined, slot: Slot<T>, item: SlotItem<T>, run: () => unknown): void => {
  try {
    const result = run();
    if (typeof (result as PromiseLike<unknown> | undefined)?.then === "function")
      (result as PromiseLike<unknown>).then(undefined, (error: unknown) => failItem(slots, slot, item, error));
  } catch (error) {
    failItem(slots, slot, item, error);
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
      failItem(currentSlots(), props.slot, action as unknown as SlotItem<unknown>, error);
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
          runItem(currentSlots(), props.slot, action as unknown as SlotItem<unknown>, () => action.run(props.subject, props.control));
          return undefined;
        })
        .children(
          action.icon === undefined ? null : Contained(h, { slot: props.slot, item: action as unknown as SlotItem<unknown>, component: action.icon }),
          h.span.class("menu-label").children(isArmed ? confirm : label),
        ),
    ];
  });
});
