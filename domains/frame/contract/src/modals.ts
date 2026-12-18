import { get, set, state } from "@lemma/web";

/** How many holds on the page's keys the modals showing have: dialogs, the palette, a question. The page's, as the module's. */
const holds = state(0);

/**
 * Marks a modal as showing over the page, until the returned release. While one shows, the keymap holds back every key
 * but a `global` action's, as it does while `Dialogs` has a dialog open. The `dialog` and `search-list` parts' defaults
 * (`look.kit`) hold one while they are drawn, so a dialog drawn with the `Dialog` part holds back the keys whether or not
 * `Dialogs` opened it. A modal a plugin draws of its own markup holds one from when it shows until it goes (attach it
 * with `ref`, and return the release). Releasing again does nothing.
 */
export const holdModal = (): (() => void) => {
  let held = true;
  set(holds, (count) => count + 1);
  return () => {
    if (!held) return;
    held = false;
    set(holds, (count) => count - 1);
  };
};

/** A modal shows over the page (`holdModal`): app-wide keys are held back. Reactive. */
export const modalShown = (): boolean => get(holds) > 0;
