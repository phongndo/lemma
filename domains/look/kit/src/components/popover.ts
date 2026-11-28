import { Portal, get, latest, local, peek, ref, set, view } from "@lemma/web";
import type { State } from "@lemma/web";
import { bindingOf, listKey, modKey, quickKey, wrapStep } from "@lemma/web/keys";
import type { Placement, PopoverProps } from "@lemma/look";
import type { KitHandle } from "./handle.ts";

const MARGIN = 8;
const GAP = 6;
let menus = 0;
const ITEMS = '[role="menuitem"]:not([aria-disabled="true"]), [role="menuitemradio"]:not([aria-disabled="true"]), [role="option"]:not([aria-disabled="true"])';

/**
 * Places `menu` against `anchor` on the preferred side, flipping when the
 * other side has more room and shifting to stay inside the viewport.
 */
const position = (anchor: DOMRect, menu: HTMLElement, placement: Placement) => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const below = vh - anchor.bottom - GAP - MARGIN;
  const above = anchor.top - GAP - MARGIN;
  const height = menu.scrollHeight;
  const wantTop = placement.startsWith("top");
  const top = wantTop ? height <= above || above >= below : !(height <= below || below >= above);
  const room = Math.max(120, top ? above : below);
  menu.style.maxHeight = `${room}px`;
  const shown = Math.min(height, room);
  const width = menu.offsetWidth;
  const left = placement.endsWith("end")
    ? anchor.right - width
    : placement === "top" || placement === "bottom"
      ? anchor.left + (anchor.width - width) / 2
      : anchor.left;
  menu.style.left = `${Math.max(MARGIN, Math.min(left, vw - width - MARGIN))}px`;
  menu.style.top = `${top ? anchor.top - GAP - shown : anchor.bottom + GAP}px`;
  menu.dataset.side = top ? "top" : "bottom";
};

/** One popover's workings, made once for it: what its trigger and menu attach, and what opens and closes it. */
const instance = (plugin: KitHandle, open: State<boolean>, now: () => PopoverProps) => {
  let trigger: HTMLButtonElement | undefined;
  let menu: HTMLElement | undefined;
  /**
   * What had focus as the menu opened: it takes focus back when the menu opened from the keys (`controller.open`, the
   * person typing on), or when the trigger can't (one out of sight, as a row's right-click menu has).
   */
  let opener: HTMLElement | undefined;
  let fromKeys = false;
  let observer: MutationObserver | undefined;
  let typed = "";
  let typedAt = 0;
  let quick = false;
  const menuId = `popover-${++menus}`;

  const items = () => (menu === undefined ? [] : [...menu.querySelectorAll<HTMLElement>(ITEMS)]);
  const activeIndex = () => items().findIndex((item) => item.dataset.active === "true");
  const search = () => menu?.querySelector<HTMLInputElement>("input") ?? undefined;
  const activate = (index: number, scroll = true) => {
    const all = items();
    all.forEach((item, i) => {
      item.dataset.active = String(i === index);
      item.id ||= `${menuId}-item-${i}`;
    });
    const active = all[index];
    // What has focus names the active item: the search field, or the menu.
    const owner = search() ?? menu;
    if (active === undefined) owner?.removeAttribute("aria-activedescendant");
    else owner?.setAttribute("aria-activedescendant", active.id);
    if (scroll) active?.scrollIntoView({ block: "nearest" });
  };
  // While mod is held, the first nine items show the key that picks them.
  const label = () =>
    items().forEach((item, i) => {
      const key = quick ? quickKey(i) : undefined;
      if (key === undefined) delete item.dataset.quickKey;
      else item.dataset.quickKey = key;
    });
  const hold = (event: KeyboardEvent | FocusEvent) => {
    const next = event instanceof KeyboardEvent && modKey(event) && !event.altKey && !event.shiftKey;
    // Held alone, mod is the menu's: handled, so the keymap's actions do not show their keys for it too (`createQuickHold`).
    if (next && bindingOf(event) === undefined) event.preventDefault();
    if (next === quick) return;
    quick = next;
    label();
  };
  const place = () => {
    if (menu !== undefined && trigger !== undefined) position(trigger.getBoundingClientRect(), menu, now().placement ?? "bottom-end");
  };

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as Node;
    if (!trigger?.contains(target) && !menu?.contains(target)) close(false);
  };
  const onReflow = () => place();
  const onBlur = () => close(false);
  let listening: readonly (() => void)[] = [];
  const attach = () => {
    listening = [
      plugin.listen(document, "pointerdown", onPointerDown, { capture: true }),
      plugin.listen(window, "resize", onReflow),
      plugin.listen(window, "scroll", onReflow, { capture: true }),
      plugin.listen(window, "blur", onBlur),
    ];
  };
  const detach = () => {
    observer?.disconnect();
    observer = undefined;
    for (const remove of listening) remove();
    listening = [];
  };

  /** `to`: where focus goes back, `"opener"` (what had it at open, from the keys) or `"trigger"` (its place in the page). */
  const close = (restoreFocus = true, to: "opener" | "trigger" = "opener") => {
    if (!peek(open)) return;
    set(open, false);
    detach();
    const back = opener;
    opener = undefined;
    if (!restoreFocus) return;
    if (to === "opener" && fromKeys && back?.isConnected === true) back.focus({ preventScroll: true });
    if (document.activeElement === back && back !== undefined) return;
    trigger?.focus({ preventScroll: true });
    if (document.activeElement !== trigger) back?.focus({ preventScroll: true });
  };
  const show = (keys = false) => {
    quick = false;
    fromKeys = keys;
    // Nothing focused rests on the page's body, which is no place to go back to.
    opener = document.activeElement instanceof HTMLElement && !(document.activeElement instanceof HTMLBodyElement) ? document.activeElement : undefined;
    now().onOpen?.();
    set(open, true);
    attach();
  };
  /** Once the menu is drawn, in the next frame: placed, its active item set, focused, and kept so as its items change. */
  const opened = () => {
    if (menu === undefined) return;
    place();
    const selected = items().findIndex((item) => item.getAttribute("aria-checked") === "true" || item.getAttribute("aria-selected") === "true");
    // A search field drives the list, so it is a combobox over the menu.
    const field = search();
    if (field !== undefined) {
      field.setAttribute("role", "combobox");
      field.setAttribute("aria-expanded", "true");
      field.setAttribute("aria-autocomplete", "list");
      field.setAttribute("aria-controls", menuId);
    }
    activate(Math.max(0, selected));
    (menu.querySelector<HTMLElement>("[data-autofocus]") ?? menu).focus({ preventScroll: true });
    // Filtering replaces items: keep one active, its labels, and the menu in place.
    observer?.disconnect();
    observer = new MutationObserver(() => {
      if (activeIndex() === -1) activate(0, false);
      else activate(activeIndex(), false);
      if (quick) label();
      place();
    });
    observer.observe(menu, { childList: true, subtree: true });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    hold(event);
    const all = items();
    const index = activeIndex();
    const inField = event.target instanceof HTMLInputElement;
    const list = event.isComposing ? undefined : listKey(event);
    if (list !== undefined) {
      event.preventDefault();
      if ("pick" in list) all[list.pick]?.click();
      else activate(wrapStep(index, list.move, all.length));
      return;
    }
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      case "Tab":
        // Back on the trigger, the menu's place in the page (the menu itself is at its end): the Tab goes on from there.
        close(true, "trigger");
        return;
      case "Home":
        if (inField) return;
        event.preventDefault();
        activate(0);
        return;
      case "End":
        if (inField) return;
        event.preventDefault();
        activate(all.length - 1);
        return;
      case "Enter":
      case " ":
        if (event.key === " " && inField) return;
        if (event.isComposing || index === -1) return;
        event.preventDefault();
        all[index]!.click();
        return;
    }
    // An item's own letter, then type-ahead, when there is no search field to type into.
    if (!inField && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const own = all.find((item) => item.getAttribute("aria-keyshortcuts")?.toLowerCase() === event.key.toLowerCase());
      if (own !== undefined) {
        event.preventDefault();
        own.click();
        return;
      }
      const at = Date.now();
      typed = at - typedAt > 600 ? event.key.toLowerCase() : typed + event.key.toLowerCase();
      typedAt = at;
      const match = all.findIndex((item) => item.textContent?.trim().toLowerCase().startsWith(typed));
      if (match !== -1) activate(match);
    }
  };
  // The pointer moves the active item, so hover and keyboard never show two highlights.
  const onPointerMove = (event: PointerEvent) => {
    const item = (event.target as HTMLElement).closest<HTMLElement>(ITEMS);
    if (item === null || item.dataset.active === "true") return;
    activate(items().indexOf(item), false);
  };

  return {
    menuId,
    close,
    show,
    toggle: () => (peek(open) ? close() : show()),
    /** The trigger's element: opened by ↓ and ↑, and handed to the controller. */
    trigger: (element: HTMLButtonElement) => {
      trigger = element;
      now().controller?.({
        open: () => {
          if (!peek(open) && !now().disabled) show(true);
        },
        close: () => close(),
      });
      const keydown = (event: KeyboardEvent) => {
        if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !peek(open)) {
          event.preventDefault();
          show();
        }
      };
      element.addEventListener("keydown", keydown);
      return () => {
        element.removeEventListener("keydown", keydown);
        detach();
        trigger = undefined;
      };
    },
    /** The menu's element, each time it opens: its keys and pointer, and what `opened` does in the next frame. */
    menu: (element: HTMLElement) => {
      menu = element;
      element.addEventListener("keydown", onKeyDown);
      element.addEventListener("keyup", hold);
      element.addEventListener("focusout", hold);
      element.addEventListener("pointermove", onPointerMove);
      const frame = requestAnimationFrame(opened);
      return () => {
        cancelAnimationFrame(frame);
        element.removeEventListener("keydown", onKeyDown);
        element.removeEventListener("keyup", hold);
        element.removeEventListener("focusout", hold);
        element.removeEventListener("pointermove", onPointerMove);
        observer?.disconnect();
        observer = undefined;
        if (menu === element) menu = undefined;
      };
    },
  };
};

/**
 * A trigger with a floating menu, made with the plugin's handle, whose `listen` hears the page while the menu is open.
 * The menu renders at the end of the page's body (`Portal`, whose place holder is in the trigger) so no
 * container clips it, and it owns keyboard navigation: arrows move the active
 * item (focus stays in a search field if there is one, which then names the
 * active item to screen readers, as the menu does without one), as do Ctrl+N/P
 * and Ctrl+J/K; Enter picks it, mod+1 … mod+9 picks the item at that place
 * (labelled while mod is held), a letter an item names as its
 * `aria-keyshortcuts` picks it, typing another letter jumps to a matching item,
 * Escape closes and returns focus: to the trigger, or to what had it at open
 * when the menu opened from the keys (`controller.open`) or the trigger can't
 * take it. Tab closes it and goes on from the trigger, its place in the page.
 *
 * Items are elements with role `menuitem`, `menuitemradio`, or `option`.
 */
export const makePopover = (plugin: KitHandle) =>
  view<PopoverProps>("Popover", (h, props, model) => {
    const open = local(model, "open", false);
    const now = latest(model, "props", props);
    const self = peek(local(model, "self", () => instance(plugin, open, now)));
    const isOpen = get(open);
    return h.button
      .class(props.triggerClass ?? "icon-button")
      .attrs({
        type: "button",
        "data-tip": isOpen ? undefined : (props.tip ?? props.label),
        "aria-label": props.label,
        "aria-haspopup": "menu",
        "aria-expanded": String(isOpen),
      })
      .disabled(props.disabled === true)
      .on("click", () => (self.toggle(), undefined))
      .onMount(ref<HTMLButtonElement>(self.trigger))
      .children(
        // The menu's placeholder (a hidden span) first: the trigger's own last child stays its own (`.select-chip > .icon:last-child`).
        isOpen
          ? Portal(h, (h) =>
              h.div
                .attrs({ id: self.menuId, class: `popover menu ${props.menuClass ?? ""}`, role: "menu", tabindex: "-1" })
                .onMount(ref<HTMLDivElement>(self.menu))
                .children(props.children(h, () => self.close())),
            )
          : null,
        props.trigger,
      );
  });
