import { defineSlot } from "@lemma/web";
import type { Accessor, Region, SlotComponent } from "@lemma/web";
import { Context } from "effect";
import type { DialogsService } from "./dialogs.ts";

/**
 * Which dialog shows, one at a time, and what it is about (`DialogState`). A dialog plugin opens its dialog with its
 * subject, draws it from `state` while it shows (keyed by its opening's `seq`), and closes its own opening.
 */
export class Dialogs extends Context.Service<Dialogs, DialogsService>()("lemma-web/Dialogs") {}

export interface LayoutService {
  /** There is a sidebar, and it is out of view: collapsed, or a closed drawer on a narrow screen. */
  readonly sidebarHidden: Accessor<boolean>;
  /**
   * Collapses or brings back the sidebar; on a narrow screen opens or closes it as a drawer, which takes focus while
   * open and gives it back as it closes. A control that runs it is marked `data-sidebar-toggle` (a DOM convention):
   * when toggling hides the control that had focus (the sidebar's own toggle as it collapses, a header's as the
   * sidebar comes back), focus goes to the marked toggle in sight.
   */
  readonly toggleSidebar: () => void;
  /** On a narrow screen the sidebar is a drawer; picking something in it closes it. */
  readonly closeDrawer: () => void;
}

export class Layout extends Context.Service<Layout, LayoutService>()("lemma-web/Layout") {}

/**
 * Mounted over the whole app in order: the browser view's pages (0, each over its place in the pane), dialogs (the
 * bundled ones at orders 10 to 40), questions (50), toasts (100), the threads' notices (110), tooltips (200). Each
 * shows itself when it should. The toasts' stack, at the top right, is the CSS anchor `--toasts`: what else stacks
 * there goes under it with `top: anchor(--toasts bottom, 56px)`, from an item after it (an anchor comes first in the
 * page), as the notices do.
 */
export const Layers = defineSlot<Region>("layers");

/** Panels docked under the app (the devtools), in order: the app shrinks to the space above them. Each sizes itself and shows itself when it should. */
export const Docks = defineSlot<Region>("docks");

export const SidebarRegion = defineSlot<Region<{ readonly onPick: () => void }>>("sidebar", { shows: "first" });

export const MainRegion = defineSlot<Region>("main", { shows: "first" });

/** Buttons at the end of the sidebar's head, across from its toggle: the sidebar's search and new thread are its defaults. `onPick` closes the drawer on narrow screens. */
export const SidebarActions = defineSlot<Region<{ readonly onPick: () => void }>>("sidebar.actions");

/** Items at the foot of the sidebar: the settings button, the connection badge. `onPick` closes the drawer on narrow screens. */
export const SidebarFooter = defineSlot<Region<{ readonly onPick: () => void }>>("sidebar.footer");

/** An item in a menu about one thing: a session, a project. */
export interface MenuAction<Subject, Control = undefined> {
  readonly label: (subject: Subject) => string;
  /** Drawn before the label, isolated: a component (`iconView("trash")` from `@lemma/look` makes an icon one). */
  readonly icon?: SlotComponent;
  /** Shown in red: it destroys something. */
  readonly danger?: boolean;
  /**
   * When it returns text, the first pick shows that, drawn as a danger button, and only a second pick runs the action.
   * Deleting one thing says `CONFIRM_DELETE` (`@lemma/look`), as everywhere one thing is deleted in place.
   */
  readonly confirm?: (subject: Subject) => string | undefined;
  /** Whether it applies to the subject: a menu lists it through `menuActions`, where a throw leaves it out as its plugin's fault. */
  readonly when?: (subject: Subject) => boolean;
  /** Starts a group: a separator comes before it. */
  readonly section?: boolean;
  /** What it throws, or what a promise it returns rejects with, is its plugin's fault (`slots.fail`), and the item leaves. */
  readonly run: (subject: Subject, control: Control) => void;
}

/**
 * In the desktop app's window (`window.lemmaDesktop`), which, unlike a browser, hands the page the keys a browser keeps
 * for its tabs, windows, and history: ⌘T, ⌘W, ⌘N, ⌘L, ⌘[ and ⌘] (Alt+← and Alt+→ off macOS), ⌘⇧[ and ⌘⇧]. An action
 * binds those only here: in a browser the page never hears some of them, and taking the rest would stop the browser's
 * own (⌘[ going back).
 */
export const inDesktop = typeof window !== "undefined" && "lemmaDesktop" in window;

/** Nothing has focus: it rests on the page's body (or nowhere). What the frame's plugins move focus from, when it is lost. */
export const nothingFocused = (element: Element | null): boolean => element === null || element instanceof HTMLBodyElement;

/**
 * Holds a passing message (a toast, a notice) while it is read: while the pointer is on it, or keyboard focus is in it.
 * Focus a click leaves on one of its buttons (Copy) does not hold it, so it still goes once the pointer leaves. `held`
 * hears each change. It attaches to the message's element (`h.div.onMount(ref(holdWhileRead(held)))`), and returns
 * what detaches it.
 */
export const holdWhileRead =
  (held: (holding: boolean) => void) =>
  (element: Element): (() => void) => {
    let pointed = false;
    let focused = false;
    const tell = () => held(pointed || focused);
    const enter = () => {
      pointed = true;
      tell();
    };
    const leave = () => {
      pointed = false;
      tell();
    };
    const focusIn = (event: Event) => {
      focused = event.target instanceof Element && event.target.matches(":focus-visible");
      tell();
    };
    const focusOut = (event: Event) => {
      // Moving within it, the next `focusin` says whether it holds.
      if (element.contains((event as FocusEvent).relatedTarget as Node | null)) return;
      focused = false;
      tell();
    };
    element.addEventListener("pointerenter", enter);
    element.addEventListener("pointerleave", leave);
    element.addEventListener("focusin", focusIn);
    element.addEventListener("focusout", focusOut);
    return () => {
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("focusin", focusIn);
      element.removeEventListener("focusout", focusOut);
    };
  };

export { ActionMenu, failItem, itemsWhere, menuActions, runItem } from "./menu.ts";
export { holdModal, modalShown } from "./modals.ts";
export { createDialogs, DialogClosed, dialogMoved, dialogOpen } from "./dialogs.ts";
export type { DialogMove, DialogOpening, DialogsService, DialogState } from "./dialogs.ts";
export { FRAME_CONTRACT } from "./version.ts";
