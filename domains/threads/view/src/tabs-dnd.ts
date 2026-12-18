import { AutoScroller, defaultPreset, DragDropManager, Feedback, PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { Accessibility } from "@dnd-kit/dom";
import { isSortable } from "@dnd-kit/dom/sortable";
import { RestrictToHorizontalAxis } from "@dnd-kit/abstract/modifiers";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";

/** What a tab becomes to take part in the drag, made by the inspector once this module has loaded. */
export { Sortable } from "@dnd-kit/dom/sortable";

/** Where an element was among its siblings, to put it back. */
interface Place {
  readonly element: Element;
  readonly before: Element | null;
  readonly after: Element | null;
  readonly parent: Element | null;
}
const placeOf = (element: Element): Place => ({
  element,
  before: element.previousElementSibling,
  after: element.nextElementSibling,
  parent: element.parentElement,
});
const putBack = ({ element, before, after, parent }: Place) => {
  if (before !== null && element.previousElementSibling !== before) before.insertAdjacentElement("afterend", element);
  else if (after !== null && element.nextElementSibling !== after) after.insertAdjacentElement("beforebegin", element);
  else if (before === null && after === null && parent !== null) parent.appendChild(element);
};

/**
 * The tabs' drag along the strip to another place among them, as the thread tabs do: the tab follows the pointer, the
 * others make room, and `move` keeps the new order on the drop; `onStart` hears which was picked up. The tab dragged
 * goes back to its place in the DOM as it drops, before `move` reorders the tabs, so the strip stays the view's to draw.
 */
export const sortableTabs = (options: {
  readonly list: () => HTMLElement | undefined;
  readonly move: (id: string, index: number) => void;
  readonly onStart: (id: string) => void;
  /** The tab picked up, until it drops. */
  readonly dragging: (id: string | undefined) => void;
}): DragDropManager => {
  const manager = new DragDropManager({
    sensors: [
      PointerSensor.configure({
        activationConstraints: (event) => [new PointerActivationConstraints.Distance({ value: event.pointerType === "touch" ? 8 : 4 })],
        // Its close button keeps its own pointer.
        preventActivation: (event) => event.target instanceof Element && event.target.closest(".thread-inspector-close") !== null,
      }),
    ],
    modifiers: [RestrictToHorizontalAxis, RestrictToElement.configure({ element: () => options.list() ?? null })],
    plugins: [
      ...defaultPreset.plugins.filter((plugin) => plugin !== Accessibility),
      AutoScroller.configure({ acceleration: 8, threshold: { x: 0.05, y: 0 } }),
      Feedback.configure({ dropAnimation: null }),
    ],
  });
  let place: Place | undefined;
  manager.monitor.addEventListener("beforedragstart", (event) => {
    const source = event.operation.source;
    if (isSortable(source) && source.element !== undefined) place = placeOf(source.element);
  });
  manager.monitor.addEventListener("dragstart", (event) => {
    const source = event.operation.source;
    if (source === null) return;
    options.dragging(source.id.toString());
    options.onStart(source.id.toString());
  });
  manager.monitor.addEventListener("dragend", (event) => {
    if (place !== undefined) putBack(place);
    place = undefined;
    options.dragging(undefined);
    const source = event.operation.source;
    if (event.canceled || !isSortable(source) || source.initialIndex === source.index) return;
    options.move(source.id.toString(), source.index);
  });
  return manager;
};
