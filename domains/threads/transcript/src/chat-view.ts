import { promptMarks, promptText, queuePlaces } from "@lemma/threads";
import type { PromptMark, TurnView } from "@lemma/threads";
import { createStickToBottom } from "@lemma/web/scroll";
import { afterDraw, effect, memo, on, owned, ref, root, signal, untrack, view } from "@lemma/web";
import type { Content } from "@lemma/web";
import { ChevronDownIcon, Spinner } from "@lemma/look";
import type { Chat } from "./config.ts";
import { FindBar } from "./find-bar.ts";
import { JUMP_MARGIN, jumpOver, locate as locatePrompts, pendingMark } from "./prompt-rail.ts";
import { PromptRail } from "./rail.ts";

/** How long a disclosure's place is held for a resize that may not come (a toggle that changes no size). */
const ANCHOR_MS = 1_000;

/** The chat's scroll position, kept with each history entry. */
const SCROLL_STATE = "chat.scroll";
/** How often, at most, the prompt rail measures where the prompts are while the layout changes (ms): each frame while a turn streams. */
const MEASURE_MS = 200;

/** The fragment that names a prompt in its thread's address: what a prompt's link ends with. */
export const promptAnchor = (eventId: string) => `prompt-${eventId}`;

/** Where `element` starts in what `scroller` scrolls, as `scrollTop` counts: a steer is inside its turn. */
const topIn = (scroller: HTMLElement, element: HTMLElement) => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;

/**
 * Where the reader is among the prompts the chat shows, for the prompt rail: which prompts' turns are in view (a turn
 * runs to the next prompt, the last to the end); the one being read: the last whose turn starts above the top third of
 * the view, or the last one at the bottom; and the nearest turns starting above and below where the view is (or is
 * going), for stepping. Located only while the rail shows, as the view scrolls or its layout changes (`relocate`).
 * `content` holds each prompt's place (`data-mark`) in `scroller`. `start` follows the layout once both are in the page,
 * and returns its end.
 */
function createPromptTracker(chat: Chat, turns: () => readonly TurnView[], scroller: () => HTMLElement, content: () => HTMLElement) {
  // Every prompt a person sent that the chat shows: each turn's, its steers, and the steers sent and not yet placed, at
  // the end. A plugin's notice is none.
  const marks = memo((): readonly PromptMark[] => [
    ...promptMarks(turns()),
    ...queuePlaces(chat.threads).joining.flatMap((steer) =>
      steer.source === undefined ? [{ key: pendingMark(steer.requestId), prompt: promptText(steer.content), reply: "" }] : [],
    ),
  ]);
  const shown = () => chat.config.promptRail && marks().length > 1;
  const [current, setCurrent] = signal(0);
  const [steps, setSteps] = signal<{ previous: number | undefined; next: number | undefined }>(
    { previous: undefined, next: undefined },
    { equals: (a, b) => a.previous === b.previous && a.next === b.next },
  );
  const [seen, setSeen] = signal<{ first: number; last: number } | undefined>(undefined, {
    equals: (a, b) => a?.first === b?.first && a?.last === b?.last,
  });
  /** The space beside the transcript's text, where the prompt rail goes. */
  const [room, setRoom] = signal(0);
  /** Where a jump is taking the view, until the scroll gets there or the reader takes it elsewhere. */
  let heading: number | undefined;
  /**
   * Where each prompt's place starts (`topIn`), by its key: measured again once the layout has changed (`moved`), at
   * most every `MEASURE_MS`, since measuring reads every place in a transcript that may be long; a scroll moves none.
   */
  let places = new Map<string | undefined, number>();
  let moved = true;
  let measuredAt = -Infinity;
  let measureLater: (() => void) | undefined;
  let started = false;
  const locate = () => {
    if (!started || !untrack(shown)) return;
    if (moved && measureLater === undefined) {
      const wait = measuredAt + MEASURE_MS - performance.now();
      if (wait > 0) measureLater = chat.after(wait, () => ((measureLater = undefined), locateSoon()));
      else {
        places = new Map();
        for (const element of content().querySelectorAll<HTMLElement>("[data-mark]")) places.set(element.dataset.mark, topIn(scroller(), element));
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
    setCurrent(found.current);
    setSeen(found.seen);
    setSteps({ previous: found.previous, next: found.next });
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
    /** Goes to the prompt whose place is `key` (`data-mark`). */
    jump: (key: string) => {
      const element = content().querySelector<HTMLElement>(`[data-mark="${CSS.escape(key)}"]`);
      if (element === null) return;
      const view = scroller();
      const target = Math.min(Math.max(0, topIn(view, element) - JUMP_MARGIN), view.scrollHeight - view.clientHeight);
      heading = Math.abs(target - view.scrollTop) < 2 ? undefined : target;
      view.scrollTo({ top: target, behavior: "smooth" });
      locate();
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

/** The prompt rail, drawn from where the tracker locates the reader: what changes as the reader scrolls draws only it. */
const TrackedRail = view<{ readonly rail: Tracker }>("ChatPromptRail", (h, { rail }) =>
  rail.shown()
    ? PromptRail(h, {
        props: {
          marks: rail.marks(),
          current: rail.current(),
          previous: rail.steps().previous,
          next: rail.steps().next,
          seen: rail.seen(),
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
  /** The transcript, which the view scrolls. */
  readonly children: Content;
}

/**
 * What one shown chat view keeps: the scroller following the output, the place restored in each history entry and
 * the linked prompt gone to, the prompt rail's tracker, and the find bar's state. Its elements are handed over as they
 * are placed (`attachScroller`, `attachContent`); once both are, it starts following them, until either goes.
 */
function createChatView(props: ChatViewProps) {
  const { chat } = props;
  const threads = chat.threads;
  let scroller: HTMLDivElement | undefined;
  let content: HTMLDivElement | undefined;
  // Follows new output while the reader is at the bottom, and leaves them alone once they scroll up.
  const stick = createStickToBottom(() => scroller);
  const stuck = stick.stuck;
  const rail = createPromptTracker(
    chat,
    chat.turns,
    () => scroller!,
    () => content!,
  );
  /** Where the reader was in this history entry (back or forward returns there), or undefined at the bottom. */
  const remembered = () => chat.router.entry<number | undefined>(SCROLL_STATE);
  /** A position to return to once the transcript is tall enough to hold it. */
  let restoring: number | undefined;
  /** `settled`: the log is loaded and drawn, so a position still out of reach (a taller or wider window) is as near as it gets. */
  const restore = (settled = false) => {
    if (scroller === undefined) return;
    const reach = scroller.scrollHeight - scroller.clientHeight;
    if (restoring === undefined || (!settled && reach < restoring)) return;
    scroller.scrollTop = Math.min(restoring, reach);
    restoring = undefined;
    stick.placed();
  };
  let saving = 0;
  const onScroll = () => {
    const lastTop = stick.lastTop();
    stick.onScroll();
    rail.scrolled(lastTop);
    if (restoring !== undefined) return;
    cancelAnimationFrame(saving);
    saving = requestAnimationFrame(() => remembered().set(stuck() ? undefined : scroller?.scrollTop));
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

  /** The prompt the address names (`#prompt-<event id>`, a prompt's link), which the view goes to once it shows it. */
  const linked = memo(() => {
    const hash = chat.router.location().hash;
    return hash.startsWith(`#${promptAnchor("")}`) ? decodeURIComponent(hash.slice(1 + promptAnchor("").length)) : undefined;
  });
  /** Puts the linked prompt at the top of the view, marked for a moment; false while it is not drawn (not loaded, or not on the branch). */
  const goToLinked = (): boolean => {
    const id = untrack(linked);
    if (scroller === undefined || content === undefined) return false;
    const element = id === undefined ? null : content.querySelector<HTMLElement>(`[data-prompt="${CSS.escape(id)}"]`);
    if (element === null) return false;
    restoring = undefined;
    rail.forget();
    scroller.scrollTop = Math.min(Math.max(0, topIn(scroller, element) - JUMP_MARGIN), scroller.scrollHeight - scroller.clientHeight);
    stick.placed();
    for (const marked of content.querySelectorAll<HTMLElement>("[data-linked]")) delete marked.dataset.linked;
    // Read the layout between, so the mark starts over on a prompt marked before.
    void element.offsetWidth;
    element.dataset.linked = "";
    return true;
  };
  /**
   * The loaded transcript has been laid out whole once (`data-drawn`): from then on a turn out of view is not drawn
   * (chat.css), and holds the place of the size it was drawn at, so every place in the thread stays where it is.
   */
  const [drawn, setDrawn] = signal(false);
  const settled = () => {
    setDrawn(true);
    if (!goToLinked()) restore(true);
  };

  const [finding, setFinding] = signal(false);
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
      });
      // Its border box: the end it pads for the composer grows with the composer, and the end stays in view.
      observer.observe(contentElement, { box: "border-box" });
      // Capture: the toggle's own handler changes the DOM before a bubbling listener would see the click.
      contentElement.addEventListener("click", noteToggle, true);
      scrollerElement.addEventListener("scroll", onScroll);
      const endRail = rail.start();
      effect(
        on(threads.activeId, () => {
          rail.forget();
          restoring = untrack(() => remembered().get());
          if (restoring === undefined) stick.follow();
          else {
            stick.release();
            // Once the thread switched to has drawn: until then the scroller holds the last one.
            afterDraw(() => restore());
          }
        }),
      );
      let settling = 0;
      effect(() => {
        cancelAnimationFrame(settling);
        if (!threads.log().loaded) return void setDrawn(false);
        // Two frames: the loaded transcript is laid out (and the resize observer has had its turn) before the wait ends.
        settling = requestAnimationFrame(() => (settling = requestAnimationFrame(settled)));
      });
      // A link to a prompt of the thread shown, followed here: the address changes, and the thread stays.
      effect(on(linked, () => untrack(() => threads.log().loaded) && goToLinked(), { defer: true }));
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
    drawn,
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
 * The transcript (`children`) as the reader scrolls it: following new output while at the bottom, back where the
 * reader was in each history entry, at the prompt the address links to, with the find bar and the prompt rail.
 */
export const ChatView = view<ChatViewProps>("ChatView", (h, props, model) => {
  const chat = owned(model, "view", () => createChatView(props));
  const threads = props.chat.threads;
  const scroller = chat.scroller();
  const content = chat.content();
  return h.div.class("chat-view").children(
    chat.finding() && scroller !== undefined && content !== undefined
      ? FindBar(h, { key: "find", props: { content, scroller, input: chat.findInputPlaced, onClose: chat.closeFind } })
      : null,
    h.div
      .key("scroller")
      .class("scroller")
      .onMount(ref<HTMLDivElement>(chat.attachScroller))
      .children(
        h.div
          .key("content")
          .class("content")
          .attr("data-drawn", chat.drawn() ? "" : undefined)
          .onMount(ref<HTMLDivElement>(chat.attachContent))
          .children(
            threads.activeId() !== undefined && !threads.log().loaded ? h.div.key("loading").class("loading").children(Spinner(h), " Loading session…") : null,
            props.children,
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
