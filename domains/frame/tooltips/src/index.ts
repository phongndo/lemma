import { Layers } from "@lemma/frame";
import { Portal, Slots, defineWebPlugin, ref, ownSignal, view } from "@lemma/web";
import styles from "./tooltips.css?inline";

const DELAY = 450;
/** Moving between controls within this window shows the next tooltip at once. */
const WARM = 400;
const MARGIN = 8;
/** The keys that move focus themselves (Tab) or have a control move it (arrows in a list or a group), without a modifier but Shift. */
const MOVES_FOCUS = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
/** How soon after such a key the focus it moves comes. */
const MOVED_WITHIN = 500;

/** A tooltip on screen: its text, where it points, and a number of its own, so each one shown is a bubble of its own. */
interface Tip {
  readonly id: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly below: boolean;
}

/**
 * One tooltip for the whole app, driven by `data-tip` attributes, so the
 * browser's native `title` bubbles never appear. Shown on hover after a delay
 * and on focus the person moves with the keys (Tab, arrows), not focus the app
 * moves (a drawer opening, a menu closing); hidden on press, scroll, or key input.
 */
export default defineWebPlugin({
  id: "frame.tooltips",
  styles,
  requires: { slots: Slots },
  setup: ({ slots }, plugin) => {
    const [tip, setTip] = ownSignal<Tip | undefined>(undefined);
    let shown = 0;
    let timer: number | undefined;
    let target: HTMLElement | undefined;
    let hiddenAt = 0;
    /** When a key that moves focus was last pressed; any other key or a press forgets it. */
    let movedAt = Number.NEGATIVE_INFINITY;

    const hide = () => {
      window.clearTimeout(timer);
      if (tip() !== undefined) hiddenAt = Date.now();
      setTip(undefined);
      target = undefined;
    };
    const show = (element: HTMLElement) => {
      const text = element.dataset.tip;
      if (text === undefined || text === "" || !element.isConnected) return;
      const rect = element.getBoundingClientRect();
      const below = rect.top < 40;
      setTip({ id: ++shown, text, x: rect.left + rect.width / 2, y: below ? rect.bottom + 6 : rect.top - 6, below });
    };
    /** Clamps a bubble horizontally once it has a width, then shows it. */
    const place = (current: Tip) => (bubble: HTMLElement) => {
      const width = bubble.offsetWidth;
      const left = Math.max(MARGIN, Math.min(current.x - width / 2, window.innerWidth - width - MARGIN));
      bubble.style.left = `${left}px`;
      bubble.style.visibility = "visible";
    };
    const schedule = (element: HTMLElement) => {
      if (element === target) return;
      window.clearTimeout(timer);
      target = element;
      const warm = tip() !== undefined || Date.now() - hiddenAt < WARM;
      setTip(undefined);
      timer = window.setTimeout(() => show(element), warm ? 0 : DELAY);
    };

    const onOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const element = (event.target as HTMLElement).closest<HTMLElement>("[data-tip]");
      if (element === null) {
        if (target !== undefined) hide();
        return;
      }
      schedule(element);
    };
    const onFocus = (event: FocusEvent) => {
      const element = event.target as HTMLElement;
      const byKeys = event.timeStamp - movedAt < MOVED_WITHIN;
      if (byKeys && element.matches?.(":focus-visible") && element.dataset.tip !== undefined) schedule(element);
    };
    const onKey = (event: KeyboardEvent) => {
      movedAt = MOVES_FOCUS.has(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey ? event.timeStamp : Number.NEGATIVE_INFINITY;
      hide();
    };
    const onPress = () => {
      movedAt = Number.NEGATIVE_INFINITY;
      hide();
    };
    plugin.listen(document, "pointerover", onOver);
    plugin.listen(document, "focusin", onFocus);
    plugin.listen(document, "focusout", hide);
    plugin.listen(document, "pointerdown", onPress, { capture: true });
    plugin.listen(document, "keydown", onKey, { capture: true });
    plugin.listen(window, "scroll", hide, { capture: true });
    plugin.listen(window, "blur", hide);
    plugin.onCleanup(() => window.clearTimeout(timer));

    const TooltipLayer = view("TooltipLayer", (h) => {
      const current = tip();
      if (current === undefined) return null;
      return Portal(h, (h) =>
        h.div
          .key(String(current.id))
          .class("tooltip", current.below && "below")
          .attr("role", "tooltip")
          .style({ top: `${current.y}px`, left: `${current.x}px`, visibility: "hidden" })
          .onMount(ref(place(current)))
          .children(current.text),
      );
    });
    slots.add(Layers, { id: "tooltips", order: 200, component: TooltipLayer });
  },
});
