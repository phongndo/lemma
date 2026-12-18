/**
 * What a thread's page keeps while it is used, as plain data: its pane's edge being dragged, its card, and its title
 * being renamed. Each move between cases is a function here, which the page calls and the tests call without a page.
 */

/** The pane's edge on one drawn page: still, or dragged by one pointer. A page drawn anew starts still. */
export type Edge = { readonly _tag: "Idle" } | { readonly _tag: "Dragging"; readonly pointerId: number };

/** What happens to the edge. */
export type EdgeEvent =
  /** A pointer pressed it, and a drag began. */
  | { readonly _tag: "Pressed"; readonly pointerId: number }
  /** The drag's pointer let go, or the browser took it back (cancelled, or its capture lost). */
  | { readonly _tag: "Released"; readonly pointerId: number }
  /** The edge went from the page: the pane closed, or fills the page. */
  | { readonly _tag: "Gone" };

export const IDLE: Edge = { _tag: "Idle" };

/** The edge after `event`. A release ends only the drag of its own pointer; a second pointer pressed mid-drag is left alone. */
export const edgeAfter = (edge: Edge, event: EdgeEvent): Edge => {
  switch (event._tag) {
    case "Pressed":
      return edge._tag === "Dragging" ? edge : { _tag: "Dragging", pointerId: event.pointerId };
    case "Released":
      return edge._tag === "Dragging" && edge.pointerId === event.pointerId ? IDLE : edge;
    case "Gone":
      return IDLE;
  }
};

/** The thread card (`ThreadCard`): closed, or open over the one thread it was asked on. */
export type Card = { readonly _tag: "Closed" } | { readonly _tag: "Open"; readonly sessionId: string };

/** What happens to the card. */
export type CardEvent =
  /** Its switch, or the palette's action, on the thread shown (none: no thread is). */
  | { readonly _tag: "Toggled"; readonly sessionId: string | undefined }
  /** Another thread shows, or none: the card is left behind, closed. */
  | { readonly _tag: "ThreadShown"; readonly sessionId: string | undefined }
  /** A menu of views opened where the card is: one at a time. */
  | { readonly _tag: "MenuOpened" };

export const CLOSED: Card = { _tag: "Closed" };

export const cardAfter = (card: Card, event: CardEvent): Card => {
  switch (event._tag) {
    case "Toggled":
      return event.sessionId === undefined || cardOpenOn(card, event.sessionId) ? CLOSED : { _tag: "Open", sessionId: event.sessionId };
    case "ThreadShown":
      return card._tag === "Open" && card.sessionId !== event.sessionId ? CLOSED : card;
    case "MenuOpened":
      return CLOSED;
  }
};

/** The card shows over `sessionId`'s chat. */
export const cardOpenOn = (card: Card, sessionId: string | undefined): boolean => card._tag === "Open" && card.sessionId === sessionId;

/** The header's title: shown, or edited in place for one thread, from its title `from` to the `draft` typed so far. */
export type Title = { readonly _tag: "Showing" } | { readonly _tag: "Renaming"; readonly sessionId: string; readonly from: string; readonly draft: string };

/** What happens to the title. */
export type TitleEvent =
  /** A double-click on it, for the thread shown, titled `title`. */
  | { readonly _tag: "Asked"; readonly sessionId: string; readonly title: string }
  | { readonly _tag: "Typed"; readonly draft: string }
  /** Enter, or the field left: its own blur, or the page going. */
  | { readonly _tag: "Committed" }
  /** Escape: the title stays as it was. */
  | { readonly _tag: "Cancelled" }
  /** Another thread shows, or none: an edit of the one left is committed. */
  | { readonly _tag: "ThreadShown"; readonly sessionId: string | undefined };

export const SHOWING: Title = { _tag: "Showing" };

/** A rename to make: `sessionId` titled `title`. */
export interface Rename {
  readonly sessionId: string;
  readonly title: string;
}

/**
 * The title after `event`, and the rename it makes: an edit committed (or left for another thread) whose draft is
 * neither blank nor the title it started from renames the thread it was for, whichever thread shows by then.
 */
export const titleAfter = (title: Title, event: TitleEvent): { readonly title: Title; readonly rename?: Rename } => {
  switch (event._tag) {
    case "Asked":
      return { title: title._tag === "Renaming" ? title : { _tag: "Renaming", sessionId: event.sessionId, from: event.title, draft: event.title } };
    case "Typed":
      return { title: title._tag === "Renaming" ? { ...title, draft: event.draft } : title };
    case "Committed":
      return committed(title);
    case "Cancelled":
      return { title: SHOWING };
    case "ThreadShown":
      return title._tag === "Renaming" && title.sessionId !== event.sessionId ? committed(title) : { title };
  }
};

const committed = (title: Title): { readonly title: Title; readonly rename?: Rename } => {
  if (title._tag === "Showing") return { title };
  const draft = title.draft.trim();
  return draft === "" || draft === title.from.trim() ? { title: SHOWING } : { title: SHOWING, rename: { sessionId: title.sessionId, title: title.draft } };
};
