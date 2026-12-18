/**
 * Where focus goes back to when a modal (a dialog, a search list) closes. It is taken as the modal attaches, not as it
 * first draws: a modal that replaces another in one draw (the next of two questions, the palette over a dialog) draws
 * while the one it replaces still has focus, and attaches before or after that one gives focus back.
 *
 * Each modal's `Held` names what had focus as it attached and, when that was in another modal, that modal's `Held`.
 * Closing, a modal gives focus to the first of these still on the page: what had it before the modal it replaced, when
 * that modal is gone.
 */
interface Held {
  readonly restoreTo: HTMLElement | undefined;
  readonly via: Held | undefined;
}

const holders = new WeakMap<Element, Held>();

/** The `Held` of the modal `element` is in, if any. */
const holderOf = (element: Element | null): Held | undefined => {
  for (let at = element; at !== null; at = at.parentElement) {
    const held = holders.get(at);
    if (held !== undefined) return held;
  }
  return undefined;
};

/** What has focus, unless it rests on the page's body, which is no place to go back to. */
const focused = (): HTMLElement | undefined => {
  const active = document.activeElement;
  return active instanceof HTMLElement && !(active instanceof HTMLBodyElement) ? active : undefined;
};

/**
 * Notes, as `modal` attaches, where focus goes back to when it closes; returns what gives it back. Focus goes back
 * only while it is in the modal or nowhere: one the person or another modal moved elsewhere stays there.
 */
export const holdFocus = (modal: Element): (() => void) => {
  const from = focused();
  const held: Held = { restoreTo: from, via: holderOf(from ?? null) };
  holders.set(modal, held);
  return () => {
    holders.delete(modal);
    const now = focused();
    if (now !== undefined && now.isConnected && !modal.contains(now)) return;
    for (let at: Held | undefined = held; at !== undefined; at = at.via) {
      if (at.restoreTo?.isConnected === true) return void at.restoreTo.focus({ preventScroll: true });
    }
  };
};
