import { Portal, get, latest, local, memo, owned, peek, ref, set, state, view } from "@lemma/web";
import { bindingOf, listKey, modKey, quickKey, wrapStep } from "@lemma/web/keys";
import type { Placement, PopoverProps } from "@lemma/look";
import type { KitHandle } from "./handle.ts";

/**
 * Which of the page's menus is open: none, or one, opened by the pointer or from the keys (`controller.open`), and
 * where focus goes back when it closes (`restoreTo`: what had it as the menu opened).
 */
export type Menu =
  | { readonly _tag: "Closed" }
  | { readonly _tag: "Open"; readonly id: string; readonly from: "pointer" | "keys"; readonly restoreTo: HTMLElement | undefined };

/** What moves a menu's state. */
export type MenuMove =
  /**
   * Opened, in place of whichever menu was open. `focused` had focus as it opened; `inOpen` says it was in the menu
   * this one replaces, which is going, so focus goes back where that menu's would.
   */
  | { readonly _tag: "Opened"; readonly id: string; readonly from: "pointer" | "keys"; readonly focused: HTMLElement | undefined; readonly inOpen: boolean }
  /** Menu `id` closed: a menu opened since stays. */
  | { readonly _tag: "Closed"; readonly id: string };

export const MenuClosed: Menu = { _tag: "Closed" };

/** The state after `move`. */
export const menuMoved = (menu: Menu, move: MenuMove): Menu => {
  switch (move._tag) {
    case "Opened":
      return { _tag: "Open", id: move.id, from: move.from, restoreTo: menu._tag === "Open" && move.inOpen ? menu.restoreTo : move.focused };
    case "Closed":
      return menu._tag === "Open" && menu.id === move.id ? MenuClosed : menu;
  }
};

/**
 * The page's menu, shared by every popover (`look.kit`'s and `api.defaults`'): opening one closes any other, so a menu
 * opened from the keys over another (the model picker's thinking, while its model menu is open) replaces it.
 */
const shown = state<Menu>(MenuClosed);
const move = (next: MenuMove) => set(shown, (menu) => menuMoved(menu, next));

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
const instance = (plugin: KitHandle, now: () => PopoverProps) => {
  let trigger: HTMLButtonElement | undefined;
  let menu: HTMLElement | undefined;
  let observer: MutationObserver | undefined;
  let typed = "";
  let typedAt = 0;
  let quick = false;
  const menuId = `popover-${++menus}`;
  /** This popover's opening, while its menu is the page's open one. */
  const opening = () => {
    const now = peek(shown);
    return now._tag === "Open" && now.id === menuId ? now : undefined;
  };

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

  /**
   * `to`: where focus goes back, `"opener"` (what had it at open, from the keys) or `"trigger"` (its place in the page).
   * What had it at open takes it back when the menu opened from the keys (`controller.open`, the person typing on), or
   * when the trigger can't (one out of sight, as a row's right-click menu has).
   */
  const close = (restoreFocus = true, to: "opener" | "trigger" = "opener") => {
    const was = opening();
    if (was === undefined) return;
    move({ _tag: "Closed", id: menuId });
    if (!restoreFocus) return;
    const back = was.restoreTo;
    if (to === "opener" && was.from === "keys" && back?.isConnected === true) back.focus({ preventScroll: true });
    if (document.activeElement === back && back !== undefined) return;
    trigger?.focus({ preventScroll: true });
    if (document.activeElement !== trigger) back?.focus({ preventScroll: true });
  };
  const show = (keys = false) => {
    quick = false;
    // Nothing focused rests on the page's body, which is no place to go back to.
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && !(active instanceof HTMLBodyElement) ? active : undefined;
    const open = peek(shown);
    const inOpen = open._tag === "Open" && focused?.closest('[role="menu"]')?.id === open.id;
    now().onOpen?.();
    move({ _tag: "Opened", id: menuId, from: keys ? "keys" : "pointer", focused, inOpen });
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
    toggle: () => (opening() === undefined ? show() : close()),
    /** The trigger's element: opened by ↓ and ↑, and handed to the controller. */
    trigger: (element: HTMLButtonElement) => {
      trigger = element;
      now().controller?.({
        open: () => {
          if (opening() === undefined && !now().disabled) show(true);
        },
        close: () => close(),
      });
      const keydown = (event: KeyboardEvent) => {
        if ((event.key === "ArrowDown" || event.key === "ArrowUp") && opening() === undefined) {
          event.preventDefault();
          show();
        }
      };
      element.addEventListener("keydown", keydown);
      return () => {
        element.removeEventListener("keydown", keydown);
        // Gone while open: the page's menu is none.
        move({ _tag: "Closed", id: menuId });
        trigger = undefined;
      };
    },
    /**
     * The menu's element, each time it opens: its keys and pointer, the page's events it hears while it shows, and what
     * `opened` does in the next frame. A menu another replaced lets go of them all as it goes.
     */
    menu: (element: HTMLElement) => {
      menu = element;
      const listening = [
        plugin.listen(document, "pointerdown", onPointerDown, { capture: true }),
        plugin.listen(window, "resize", onReflow),
        plugin.listen(window, "scroll", onReflow, { capture: true }),
        plugin.listen(window, "blur", onBlur),
      ];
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
        for (const remove of listening) remove();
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
 * One menu is open on the page at a time (`Menu`): opening one closes any other.
 *
 * Items are elements with role `menuitem`, `menuitemradio`, or `option`.
 */
export const makePopover = (plugin: KitHandle) =>
  view<PopoverProps>("Popover", (h, props, model) => {
    const now = latest(model, "props", props);
    const self = peek(local(model, "self", () => instance(plugin, now)));
    // Its own part of the page's menu: a menu opening elsewhere redraws only the popovers it opens or closes.
    const isOpen = owned(model, "open", () =>
      memo(() => {
        const menu = get(shown);
        return menu._tag === "Open" && menu.id === self.menuId;
      }),
    )();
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
