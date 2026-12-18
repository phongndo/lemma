import { markKey, promptMarks, promptText, queuePlaces } from "@lemma/threads";
import type { PromptMark, TurnView } from "@lemma/threads";
import { createStickToBottom } from "@lemma/web/scroll";
import { afterDraw, batch, currentOwner, effect, memo, on, owned, ref, root, signalOf, untrack, view } from "@lemma/web";
import type { Content, LiveH, Owner } from "@lemma/web";
import { ChevronDownIcon, Spinner } from "@lemma/look";
import type { Chat } from "./config.ts";
import { FindBar } from "./find-bar.ts";
import { JUMP_MARGIN, jumpOver, locate as locatePrompts, pendingMark } from "./prompt-rail.ts";
import { PromptRail } from "./rail.ts";
import type { Anchor } from "./turn-window.ts";
import { createTurnWindow } from "./windowing.ts";
import type { TurnWindow } from "./windowing.ts";

/** How long a disclosure's place is held for a resize that may not come (a toggle that changes no size). */
const ANCHOR_MS = 1_000;

/** The chat's scroll position, kept with each history entry: a place in a turn (`Anchor`), or a scroll position. */
const SCROLL_STATE = "chat.scroll";
/** How often, at most, the prompt rail measures where the prompts are while the layout changes (ms): each frame while a turn streams. */
const MEASURE_MS = 200;

/** The fragment that names a prompt in its thread's address: what a prompt's link ends with. */
export const promptAnchor = (eventId: string) => `prompt-${eventId}`;

/** Where `element` starts in what `scroller` scrolls, as `scrollTop` counts: a steer is inside its turn. */
const topIn = (scroller: HTMLElement, element: HTMLElement) => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;

/** `top` kept within where `scroller` can go. */
const within = (scroller: HTMLElement, top: number) => Math.min(Math.max(0, top), scroller.scrollHeight - scroller.clientHeight);

/** Each prompt mark's turn, by the mark's key (`PromptMark.key`): the turn's own key for its opening prompt, a steer's for each steer. */
const turnsOfMarks = (turns: readonly TurnView[]): Map<string, string> => {
  const found = new Map<string, string>();
  for (const turn of turns) {
    let opening = true;
    for (const item of turn.items) {
      if (item.kind !== "user") continue;
      found.set(opening ? turn.key : markKey(turn, item), turn.key);
      opening = false;
    }
  }
  return found;
};

/**
 * Where the reader is among the prompts the chat shows, for the prompt rail: which prompts' turns are in view (a turn
 * runs to the next prompt, the last to the end); the one being read: the last whose turn starts above the top third of
 * the view, or the last one at the bottom; and the nearest turns starting above and below where the view is (or is
 * going), for stepping. Located only while the rail shows, as the view scrolls or its layout changes (`relocate`).
 * A prompt drawn is measured where it is (`data-mark` in `content`); one in a turn not drawn is where the turn window
 * places its turn. `start` follows the layout once both are in the page, and returns its end.
 */
function createPromptTracker(
  chat: Chat,
  owner: Owner,
  turns: () => readonly TurnView[],
  scroller: () => HTMLElement,
  content: () => HTMLElement,
  turnWindow: TurnWindow,
  placed: () => void,
) {
  // Every prompt a person sent that the chat shows: each turn's, its steers, and the steers sent and not yet placed, at
  // the end. A plugin's notice is none.
  const marks = memo((): readonly PromptMark[] => [
    ...promptMarks(turns()),
    ...queuePlaces(chat.threads).joining.flatMap((steer) =>
      steer.source === undefined ? [{ key: pendingMark(steer.requestId), prompt: promptText(steer.content), reply: "" }] : [],
    ),
  ]);
  const markTurns = memo(() => turnsOfMarks(turns()));
  const shown = () => chat.config.promptRail && marks().length > 1;
  const [current, setCurrent] = signalOf(owner, 0);
  const [steps, setSteps] = signalOf<{ previous: number | undefined; next: number | undefined }>(
    owner,
    { previous: undefined, next: undefined },
    { equals: (a, b) => a.previous === b.previous && a.next === b.next },
  );
  const [seen, setSeen] = signalOf<{ first: number; last: number } | undefined>(owner, undefined, {
    equals: (a, b) => a?.first === b?.first && a?.last === b?.last,
  });
  /** The space beside the transcript's text, where the prompt rail goes. */
  const [room, setRoom] = signalOf(owner, 0);
  /** Where a jump is taking the view, until the scroll gets there or the reader takes it elsewhere. */
  let heading: number | undefined;
  /**
   * Where each prompt's place starts (`topIn`), by its key: measured again once the layout has changed (`moved`), at
   * most every `MEASURE_MS`, since measuring reads every place drawn; a scroll moves none.
   */
  let places = new Map<string, number>();
  let moved = true;
  let measuredAt = -Infinity;
  let measureLater: (() => void) | undefined;
  let started = false;
  const measure = () => {
    places = new Map();
    for (const element of content().querySelectorAll<HTMLElement>("[data-mark]"))
      if (element.dataset.mark !== undefined) places.set(element.dataset.mark, topIn(scroller(), element));
    const owners = untrack(markTurns);
    for (const mark of untrack(marks)) {
      if (places.has(mark.key)) continue;
      const turn = owners.get(mark.key);
      const top = turn === undefined ? undefined : turnWindow.topOf(turn);
      if (top !== undefined) places.set(mark.key, top);
    }
  };
  const locate = () => {
    if (!started || !untrack(shown)) return;
    if (moved && measureLater === undefined) {
      const wait = measuredAt + MEASURE_MS - performance.now();
      if (wait > 0) measureLater = chat.after(wait, () => ((measureLater = undefined), locateSoon()));
      else {
        measure();
        moved = false;
        measuredAt = performance.now();
      }
    }
    const view = scroller();
    const found = locatePrompts(
      untrack(marks).map((mark) => places.get(mark.key)),
      { top: view.scrollTop, height: view.clientHeight, scrollHeight: view.scrollHeight },
      heading,
    );
    // Told at once: the ticks paint where the reader is once, not once for each.
    batch(() => {
      setCurrent(found.current);
      setSeen(found.seen);
      setSteps({ previous: found.previous, next: found.next });
    });
  };
  let locating = 0;
  const locateSoon = () => {
    cancelAnimationFrame(locating);
    locating = requestAnimationFrame(locate);
  };
  /** The layout changed: the places are measured again before the next locating, or as soon after the last as allowed. */
  const relocate = () => {
    moved = true;
    locateSoon();
  };
  return {
    marks,
    shown,
    current,
    steps,
    seen,
    room,
    relocate,
    /** Follows the room beside the text, and locates the reader whenever the rail shows again. */
    start: () =>
      root((dispose) => {
        started = true;
        // The text moves with the view's width and with the content's (the width setting, the narrow layout's padding).
        // From the view's edge, so the scroller's left gutter counts.
        const measure = new ResizeObserver(() =>
          setRoom(content().getBoundingClientRect().left - scroller().getBoundingClientRect().left + parseFloat(getComputedStyle(content()).paddingLeft)),
        );
        measure.observe(scroller());
        measure.observe(content());
        // The rail shown again (its setting, a second prompt) is located at once.
        effect(on(shown, (now) => now && relocate()));
        return () => {
          started = false;
          measure.disconnect();
          cancelAnimationFrame(locating);
          measureLater?.();
          measureLater = undefined;
          dispose();
        };
      }),
    /**
     * Goes to the prompt whose place is `key` (`data-mark`): drawn, smoothly; in a turn not drawn, once the turn window
     * has drawn it there.
     */
    jump: (key: string) => {
      const element = content().querySelector<HTMLElement>(`[data-mark="${CSS.escape(key)}"]`);
      const view = scroller();
      if (element !== null) {
        const target = within(view, topIn(view, element) - JUMP_MARGIN);
        heading = Math.abs(target - view.scrollTop) < 2 ? undefined : target;
        view.scrollTo({ top: target, behavior: "smooth" });
        locate();
        return;
      }
      const turn = untrack(markTurns).get(key);
      if (turn === undefined) return;
      heading = undefined;
      turnWindow.aim({ key: turn, offset: -JUMP_MARGIN });
      turnWindow.whenDrawn(turn, () => {
        const found = content().querySelector<HTMLElement>(`[data-mark="${CSS.escape(key)}"]`);
        if (found !== null) view.scrollTop = within(view, topIn(view, found) - JUMP_MARGIN);
        turnWindow.release();
        placed();
        relocate();
      });
    },
    /** The view scrolled from `lastTop`: a jump it went past is over, and the reader is located again. */
    scrolled: (lastTop: number) => {
      if (heading !== undefined && jumpOver(heading, scroller().scrollTop, lastTop)) heading = undefined;
      locateSoon();
    },
    /** The view goes somewhere a jump was not taking it: another thread, a linked prompt. */
    forget: () => {
      heading = undefined;
    },
  };
}

type Tracker = ReturnType<typeof createPromptTracker>;

/**
 * The prompt rail, drawn from where the tracker locates the reader: what changes as the reader scrolls draws only it,
 * and of it only the steps (the ticks read `current` and `seen` themselves).
 */
const TrackedRail = view<{ readonly rail: Tracker }>("ChatPromptRail", (h, { rail }) =>
  rail.shown()
    ? PromptRail(h, {
        props: {
          marks: rail.marks(),
          current: rail.current,
          previous: rail.steps().previous,
          next: rail.steps().next,
          seen: rail.seen,
          room: rail.room(),
          onJump: rail.jump,
        },
      })
    : h.text(""),
);

export interface ChatViewProps {
  readonly chat: Chat;
  /** Hands the plugin what opens the find bar (focusing it when open) while the view is shown, and undefined once it is not. */
  readonly findWith: (open: (() => void) | undefined) => void;
  /** The transcript, which the view scrolls, drawing the turns `turnWindow` says (its `frame`), each measured (its `measure`). */
  readonly transcript: (h: LiveH, turnWindow: TurnWindow) => Content;
}

/** A place kept with a history entry: a place in a turn, or a scroll position (an entry from before places were kept so). */
type Saved = Anchor | number;

/**
 * What one shown chat view keeps: the scroller following the output, the turns drawn (the turn window), the place
 * restored in each history entry and the linked prompt gone to, the prompt rail's tracker, and the find bar's state.
 * Its elements are handed over as they are placed (`attachScroller`, `attachContent`); once both are, it starts
 * following them, until either goes. Made in its instance (`owned`): its state ends with it.
 */
function createChatView(props: ChatViewProps) {
  const { chat } = props;
  const threads = chat.threads;
  const owner = currentOwner()!;
  let scroller: HTMLDivElement | undefined;
  let content: HTMLDivElement | undefined;
  // Follows new output while the reader is at the bottom, and leaves them alone once they scroll up.
  const stick = createStickToBottom(() => scroller);
  const stuck = stick.stuck;
  const turnWindow = createTurnWindow({ owner, turns: chat.turns, thread: threads.activeId, stuck, scroller: () => scroller, content: () => content });
  const rail = createPromptTracker(
    chat,
    owner,
    chat.turns,
    () => scroller!,
    () => content!,
    turnWindow,
    () => stick.placed(),
  );
  /** Where the reader was in this history entry (back or forward returns there), or undefined at the bottom. */
  const remembered = () => chat.router.entry<Saved | undefined>(SCROLL_STATE);
  /** A place to return to once the transcript holds it: its turn drawn, or tall enough. */
  let restoring: Saved | undefined;
  /** `settled`: the log is loaded and drawn, so a place still out of reach (a taller or wider window, a turn gone) is as near as it gets. */
  const restore = (settled = false) => {
    if (scroller === undefined || restoring === undefined) return;
    const reach = scroller.scrollHeight - scroller.clientHeight;
    let target: number | undefined;
    if (typeof restoring === "number") target = restoring;
    else {
      const turn = turnWindow.turnElement(restoring.key);
      target = turn === undefined ? undefined : topIn(scroller, turn) + restoring.offset;
    }
    if (!settled && (target === undefined || reach < target)) return;
    restoring = undefined;
    // A place in a turn no longer on the branch: the end, as a new thread opens.
    if (target === undefined) {
      turnWindow.aim(undefined);
      stick.follow();
      return;
    }
    scroller.scrollTop = Math.min(Math.max(0, target), reach);
    turnWindow.release();
    stick.placed();
  };
  /** Heads to `saved`, a place kept with the history entry shown: its turn drawn first, then the view put there. None: the end. */
  const headTo = (saved: Saved | undefined) => {
    restoring = saved;
    if (saved === undefined) {
      turnWindow.aim(undefined);
      stick.follow();
      return;
    }
    stick.release();
    turnWindow.aim(typeof saved === "number" ? { scrollTop: saved } : saved);
    // Once the thread switched to has drawn: until then the scroller holds the last one.
    afterDraw(() => restore());
  };
  let saving = 0;
  const onScroll = () => {
    const lastTop = stick.lastTop();
    stick.onScroll();
    rail.scrolled(lastTop);
    // While the view is being placed, the place it is headed to decides what is drawn.
    if (!turnWindow.aiming()) turnWindow.track();
    if (restoring !== undefined) return;
    cancelAnimationFrame(saving);
    // The entry scrolled in: one gone to before the frame (a link followed) keeps its own place.
    const entry = remembered();
    saving = requestAnimationFrame(() => entry.set(stuck() ? undefined : turnWindow.anchorAtTop()));
  };

  /** A disclosure the reader just opened or closed: it stays where it was on screen rather than the view jumping to the bottom. */
  let anchor: { readonly element: Element; readonly top: number } | undefined;
  /** Drops the anchor once the toggle has drawn and had its resize heard, or changed no size, which leaves nothing to hold. */
  let anchorEnds: (() => void) | undefined;
  const noteToggle = (event: MouseEvent) => {
    const button = (event.target as Element | null)?.closest?.("button[aria-expanded]");
    if (button === null || button === undefined) return;
    anchor = { element: button, top: button.getBoundingClientRect().top };
    // The toggle draws a task or more after the click, later on a busy page: the first resize after it takes the anchor,
    // and one that changes no size lets it go after a while, longer than any draw takes.
    anchorEnds?.();
    anchorEnds = chat.after(ANCHOR_MS, () => (anchor = undefined));
  };

  /**
   * Draws turn `key`, if it is not, near the top of the view, and runs `then` once it is on the page: a place gone to
   * that the window may not draw (a linked prompt, a find's match).
   */
  const show = (key: string, then: (turn: HTMLElement) => void) => {
    const drawn = turnWindow.turnElement(key);
    if (drawn !== undefined) return then(drawn);
    turnWindow.aim({ key, offset: -JUMP_MARGIN });
    turnWindow.whenDrawn(key, (turn) => {
      if (scroller !== undefined) scroller.scrollTop = within(scroller, topIn(scroller, turn) - JUMP_MARGIN);
      turnWindow.release();
      stick.placed();
      then(turn);
    });
  };

  /** The prompt the address names (`#prompt-<event id>`, a prompt's link), which the view goes to once it shows it. */
  const linked = memo(() => {
    const hash = chat.router.location().hash;
    return hash.startsWith(`#${promptAnchor("")}`) ? decodeURIComponent(hash.slice(1 + promptAnchor("").length)) : undefined;
  });
  /** The link the address names in the thread shown, by thread and prompt, as `linkDone` holds it. */
  const linkKey = (): string | undefined => {
    const id = untrack(linked);
    const thread = untrack(threads.activeId);
    return id === undefined || thread === undefined ? undefined : `${thread}#${id}`;
  };
  /**
   * The link (`linkKey`) the view went to, or passed over for a place kept with the history entry. A link is gone to
   * once each time its address is: not again as its log loads anew (a reconnect, a plugin reloaded, a kept log's reply).
   */
  let linkDone: string | undefined;
  /** Whether the address links a prompt of the thread shown that the view has yet to go to. */
  const linkWaits = () => {
    const key = linkKey();
    return key !== undefined && key !== linkDone;
  };
  /**
   * Puts the linked prompt at the top of the view, marked for a moment, once its turn is drawn; false once gone to, and
   * while its thread does not show it (not loaded, or not on the branch).
   */
  const goToLinked = (): boolean => {
    const id = untrack(linked);
    if (scroller === undefined || content === undefined || id === undefined || !linkWaits()) return false;
    const turn = untrack(chat.turns).find((each) => each.items.some((item) => item.kind === "user" && item.id === id));
    if (turn === undefined) return false;
    linkDone = linkKey();
    restoring = undefined;
    rail.forget();
    show(turn.key, (drawn) => {
      const element = drawn.querySelector<HTMLElement>(`[data-prompt="${CSS.escape(id)}"]`);
      if (scroller === undefined || content === undefined || element === null) return;
      scroller.scrollTop = within(scroller, topIn(scroller, element) - JUMP_MARGIN);
      turnWindow.release();
      stick.placed();
      for (const marked of content.querySelectorAll<HTMLElement>("[data-linked]")) delete marked.dataset.linked;
      // Read the layout between, so the mark starts over on a prompt marked before.
      void element.offsetWidth;
      element.dataset.linked = "";
    });
    return true;
  };
  /** The loaded transcript has been laid out: the linked prompt is gone to, or the place restored as near as it gets. */
  const settled = () => {
    if (!goToLinked()) restore(true);
  };

  const [finding, setFinding] = signalOf(owner, false);
  let findInput: HTMLInputElement | undefined;
  /** What had focus before the find bar took it, given back when it closes. */
  let returnTo: Element | null = null;
  const openFind = () => {
    if (!finding()) {
      returnTo = document.activeElement;
      setFinding(true);
    }
    // The bar draws after this: its input focuses itself once placed (`findInputPlaced`).
    findInput?.focus();
    findInput?.select();
  };
  const findInputPlaced = (element: HTMLInputElement) => {
    findInput = element;
    element.focus();
    element.select();
  };
  const closeFind = () => {
    setFinding(false);
    findInput = undefined;
    if (returnTo instanceof HTMLElement && returnTo.isConnected) returnTo.focus();
    returnTo = null;
  };

  /** Follows the scroller and its content while both are in the page. */
  const start = (scrollerElement: HTMLDivElement, contentElement: HTMLDivElement) =>
    root((dispose) => {
      // Follow new output while the reader is at the bottom; leave them alone once they scroll up.
      const observer = new ResizeObserver(() => {
        const held = anchor;
        anchor = undefined;
        if (held !== undefined && held.element.isConnected) {
          scrollerElement.scrollTop += held.element.getBoundingClientRect().top - held.top;
          stick.placed();
        } else if (restoring !== undefined) restore();
        else stick.keep();
        rail.relocate();
        // What is drawn follows the view's size from the next frame: drawing now would resize again within this one.
        if (!turnWindow.aiming()) turnWindow.trackSoon();
      });
      // Its border box: the end it pads for the composer grows with the composer, and the end stays in view.
      observer.observe(contentElement, { box: "border-box" });
      observer.observe(scrollerElement);
      // Capture: the toggle's own handler changes the DOM before a bubbling listener would see the click.
      contentElement.addEventListener("click", noteToggle, true);
      scrollerElement.addEventListener("scroll", onScroll);
      const endRail = rail.start();
      const endWindow = turnWindow.start(contentElement);
      afterDraw(() => turnWindow.track());
      let settling = 0;
      /** Settles in two frames: the loaded transcript is laid out (and the resize observer has had its turn) before the wait ends. */
      const settleSoon = () => {
        cancelAnimationFrame(settling);
        settling = requestAnimationFrame(() => (settling = requestAnimationFrame(settled)));
      };
      // The address shown: its thread, and the prompt it links.
      const address = memo(() => ({ thread: threads.activeId(), link: linked() }), {
        equals: (a, b) => a.thread === b.thread && a.link === b.link,
      });
      effect(
        on(address, (now, before) => {
          rail.forget();
          const saved = remembered().get();
          const switched = before === undefined || now.thread !== before.thread;
          if (switched) {
            // A scroll of the thread left saves nothing in the entry of the one shown.
            cancelAnimationFrame(saving);
            linkDone = undefined;
          }
          // A place kept with the history entry wins over the prompt its address links: back to it returns where the
          // reader was.
          if (saved !== undefined) linkDone = linkKey();
          if (switched || saved !== undefined) headTo(saved);
          // Another address of the thread shown (a link followed, back or forward) is placed now, if its log has loaded;
          // a thread switched to, once its log has.
          if (!switched && threads.log().loaded) {
            if (saved === undefined) goToLinked();
            else settleSoon();
          }
        }),
      );
      /** The thread the view settled in: it settles once each time a thread's log loads. */
      let settledIn: string | undefined;
      effect(() => {
        const thread = threads.activeId();
        if (!threads.log().loaded) {
          cancelAnimationFrame(settling);
          settledIn = undefined;
          return;
        }
        // A link still to go to waits for its prompt, which may come with the log's next events (a kept log shown, then
        // the host's reply).
        const waiting = linkWaits();
        if (waiting) chat.turns();
        if (settledIn === thread && !waiting) return;
        settledIn = thread;
        settleSoon();
      });
      props.findWith(openFind);
      return () => {
        props.findWith(undefined);
        observer.disconnect();
        contentElement.removeEventListener("click", noteToggle, true);
        scrollerElement.removeEventListener("scroll", onScroll);
        cancelAnimationFrame(saving);
        cancelAnimationFrame(settling);
        anchorEnds?.();
        endRail();
        endWindow();
        dispose();
      };
    });
  let stop: (() => void) | undefined;
  const placed = () => {
    stop?.();
    stop = scroller !== undefined && content !== undefined ? start(scroller, content) : undefined;
  };
  return {
    stick,
    rail,
    turnWindow,
    show,
    finding,
    closeFind,
    findInputPlaced,
    scroller: () => scroller,
    content: () => content,
    attachScroller: (element: HTMLDivElement) => {
      scroller = element;
      placed();
      return () => {
        scroller = undefined;
        placed();
      };
    },
    attachContent: (element: HTMLDivElement) => {
      content = element;
      placed();
      return () => {
        content = undefined;
        placed();
      };
    },
  };
}

/**
 * The transcript as the reader scrolls it: following new output while at the bottom, back where the reader was in each
 * history entry, at the prompt the address links to, with the find bar and the prompt rail. A long thread draws only
 * the turns near the view (`createTurnWindow`).
 */
export const ChatView = view<ChatViewProps>("ChatView", (h, props, model) => {
  const chat = owned(model, "view", () => createChatView(props));
  const threads = props.chat.threads;
  const scroller = chat.scroller();
  const content = chat.content();
  return h.div.class("chat-view").children(
    chat.finding() && scroller !== undefined && content !== undefined
      ? FindBar(h, {
          key: "find",
          props: {
            content,
            scroller,
            turns: props.chat.turns,
            fold: props.chat.config.foldWork,
            show: chat.show,
            input: chat.findInputPlaced,
            onClose: chat.closeFind,
          },
        })
      : null,
    h.div
      .key("scroller")
      .class("scroller")
      .onMount(ref<HTMLDivElement>(chat.attachScroller))
      .children(
        h.div
          .key("content")
          .class("content")
          .onMount(ref<HTMLDivElement>(chat.attachContent))
          .children(
            threads.activeId() !== undefined && !threads.log().loaded ? h.div.key("loading").class("loading").children(Spinner(h), " Loading session…") : null,
            props.transcript(h, chat.turnWindow),
            threads.log().error ? h.div.key("error").class("callout callout-error").children(`Could not load the full session: ${threads.log().error}`) : null,
          ),
        !chat.stick.stuck()
          ? h.button
              .key("jump")
              .class("jump")
              .attr("aria-label", "Jump to latest")
              .on("click", () => (chat.stick.follow(true), undefined))
              .children(ChevronDownIcon(h))
          : null,
      ),
    TrackedRail(h, { key: "rail", props: { rail: chat.rail } }),
  );
});
