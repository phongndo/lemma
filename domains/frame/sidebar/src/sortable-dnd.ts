import { Accessibility, AutoScroller, DragDropManager, Droppable, Feedback, PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { Sortable, isSortable } from "@dnd-kit/dom/sortable";
import { RestrictToVerticalAxis } from "@dnd-kit/abstract/modifiers";
import { RestrictToElement } from "@dnd-kit/dom/modifiers";

import type { SortHandlers, Sorter } from "./sortable.ts";

/** What dnd-kit puts in a dragged element's place while it drags: not an item. */
const PLACEHOLDER = "[data-dnd-placeholder]";

/** An item's place among its list's items. */
const indexOf = (element: Element): number =>
  element.parentElement === null ? -1 : [...element.parentElement.children].filter((child) => !child.matches(PLACEHOLDER)).indexOf(element);

/**
 * The list's drag and drop, on dnd-kit's DOM manager: a thread follows the pointer up and down the list, the others make
 * room, and where it is when dropped says what the drop does (`dropped`). `over` hears each item it is dragged onto, and
 * the list moves it (`dragTo`) rather than the sortable moving rows itself. Only the pointer moves it: an item it is over
 * goes past it only while the pointer heads that way (`above` says which way the item is), so rows the sections' names
 * push under a still pointer do not move it.
 *
 * Each item's index is its place in the list as drawn (`list`), set once the list has moved its rows, so dnd-kit
 * animates a row from where it was to where it is. The dragged element is put back where the list last drew it when the
 * drag ends, as dnd-kit's framework adapters do.
 */
export const createDndSorter = (handlers: () => SortHandlers): Sorter => {
  const manager = new DragDropManager({
    sensors: [
      PointerSensor.configure({
        activationConstraints: (event) => [new PointerActivationConstraints.Distance({ value: event.pointerType === "touch" ? 10 : 6 })],
        // Its buttons and the title being renamed keep their own pointer.
        preventActivation: (event) => event.target instanceof Element && event.target.closest("button, input") !== null,
      }),
    ],
    modifiers: [RestrictToVerticalAxis, RestrictToElement.configure({ element: () => handlers().list() ?? null })],
    plugins: (defaults) => [
      ...defaults.filter((plugin) => plugin !== Accessibility),
      AutoScroller.configure({ acceleration: 8, threshold: { x: 0, y: 0.1 } }),
      Feedback.configure({ dropAnimation: null }),
    ],
  });
  const sortables = new Map<Element, Sortable>();

  // Where the list last drew the dragged element, to put it back there when the drag ends.
  let saved: { readonly element: Element; readonly prev: Element | null; readonly next: Element | null; readonly parent: Element | null } | undefined;
  const savePosition = (element: Element) => {
    const prev = element.previousElementSibling;
    const next = element.nextElementSibling;
    saved = { element, prev: prev === element ? null : prev, next: next === element ? null : next, parent: element.parentElement };
  };
  const restorePosition = (element: Element) => {
    if (saved === undefined || saved.element !== element) return;
    const { prev, next, parent } = saved;
    if (prev !== null && element.previousElementSibling !== prev) prev.insertAdjacentElement("afterend", element);
    else if (next !== null && element.nextElementSibling !== next) next.insertAdjacentElement("beforebegin", element);
    else if (prev === null && next === null && parent !== null) parent.appendChild(element);
  };

  let y: number | undefined;
  let up: boolean | undefined;
  /** The item it is over, until the pointer heads its way. */
  let waiting: string | undefined;
  const settle = () => {
    if (waiting === undefined || up === undefined) return;
    const above = handlers().above(waiting);
    if (above !== undefined && above !== up) return;
    handlers().over(waiting);
    waiting = undefined;
  };
  const { monitor } = manager;
  const listening = [
    monitor.addEventListener("beforedragstart", (event) => {
      const source = event.operation.source;
      if (isSortable(source) && source.element !== undefined) savePosition(source.element);
    }),
    monitor.addEventListener("dragstart", (event) => {
      y = undefined;
      up = undefined;
      waiting = undefined;
      const source = event.operation.source;
      if (source !== null) handlers().start(source.id.toString());
    }),
    monitor.addEventListener("dragmove", (event) => {
      const next = event.operation.position.current.y;
      if (y !== undefined && next !== y) up = next < y;
      y = next;
      settle();
    }),
    monitor.addEventListener("dragover", (event) => {
      // The list moves the thread itself.
      event.preventDefault();
      waiting = event.operation.target?.id.toString();
      if (waiting === undefined) handlers().over(undefined);
      else settle();
    }),
    monitor.addEventListener("dragend", (event) => {
      const source = event.operation.source;
      if (isSortable(source) && source.element !== undefined) restorePosition(source.element);
      saved = undefined;
      handlers().end(event.canceled);
    }),
  ];

  /** Each item's index is its place now; an item that moved while nothing drags takes its new shape. */
  const sync = () => {
    for (const [element, sortable] of sortables) {
      const index = indexOf(element);
      if (index === -1 || index === sortable.index) continue;
      sortable.index = index;
      if (manager.dragOperation.status.idle && sortable.transition?.idle === true) sortable.refreshShape();
    }
    // The list drew the dragged element where it is now.
    const source = manager.dragOperation.source;
    if (!manager.dragOperation.status.idle && isSortable(source) && source.element !== undefined) savePosition(source.element);
  };

  return {
    item: (id, head) => (element) => {
      const sortable = new Sortable(
        { id, index: indexOf(element), element, register: false, disabled: head ? { draggable: true, droppable: false } : false },
        manager,
      );
      sortables.set(element, sortable);
      const unregister = sortable.register();
      return () => {
        sortables.delete(element);
        unregister?.();
        sortable.destroy();
      };
    },
    zone: (id) => (element) => {
      const droppable = new Droppable({ id, element, register: false }, manager);
      const unregister = droppable.register();
      return () => {
        unregister?.();
        droppable.destroy();
      };
    },
    list: (element) => {
      sync();
      const observer = new MutationObserver(sync);
      observer.observe(element, { childList: true });
      return () => observer.disconnect();
    },
    destroy: () => {
      for (const stop of listening) stop();
      manager.destroy();
    },
  };
};
