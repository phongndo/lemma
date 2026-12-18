import { TICK_SCALE_REST, cardTop, tickAt, tickLook, tickNear, ticksChanged } from "./prompt-rail.ts";
import type { TickState } from "./prompt-rail.ts";
import type { PromptMark } from "@lemma/threads";
import { effect, get, latest, local, owned, ref, root, set, view } from "@lemma/web";
import type { Accessor } from "@lemma/web";
import { ChevronIcon, markdownText } from "@lemma/look";

/** With less space than this beside the transcript's text, the prompt rail shows only while pointed at or focused. */
const RAIL_ROOM = 48;
/** How much of an answer the card reads: more than its three lines hold. */
const PREVIEW_SOURCE = 2000;
/** The card keeps this far inside the chat view. */
const CARD_INSET = 8;

export interface PromptRailProps {
  readonly marks: readonly PromptMark[];
  /**
   * The index of the prompt being read. Read as it changes by the ticks alone, which paint the few it changes: a scroll
   * draws none of the rail again.
   */
  readonly current: Accessor<number>;
  /** Where the previous and next buttons go. */
  readonly previous: number | undefined;
  readonly next: number | undefined;
  /** The indices of the first and last prompts whose turns are in view, read as `current` is. */
  readonly seen: Accessor<{ readonly first: number; readonly last: number } | undefined>;
  /** The space between the chat's left edge and the transcript's text, in pixels. */
  readonly room: number;
  readonly onJump: (key: string) => void;
}

/**
 * A tick per prompt the chat shows (steers too, alike) along the chat's left edge, evenly spaced and squeezed
 * together when there are too many to fit. Pointing anywhere on the strip
 * picks the nearest tick and previews its prompt and answer in a card level
 * with it; clicking goes there. Each tick is also a button: one tab stop, the
 * arrow keys, Home, and End move between them. The ticks of the turns in view
 * are lit. The strip keeps to the space beside the transcript's text
 * (`--room`), so it never covers what the reader is selecting, and sits level
 * with the middle of the chat view, as far as it leaves room. The ticks are
 * drawn again only when the prompts change (`RailTicks`); what else each shows
 * (`TickState`) is painted on the few it changes (`paintTicks`), as the reader
 * scrolls or points along the strip.
 */
export const PromptRail = view<PromptRailProps>("PromptRail", (h, props, model) => {
  const now = latest(model, "props", props);
  const hovered = local<number | undefined>(model, "hovered", undefined);
  const focused = local<number | undefined>(model, "focused", undefined);
  const count = props.marks.length;
  /** The prompt the card shows: the one pointed at, else the one focused, of `count`. */
  const activeOf = (count: number) => {
    const index = get(hovered) ?? get(focused);
    return index !== undefined && index < count ? index : undefined;
  };
  const active = activeOf(count);
  const mark = active === undefined ? undefined : props.marks[active]!;
  const shown = mark === undefined ? undefined : { prompt: mark.prompt, reply: markdownText(mark.reply.slice(0, PREVIEW_SOURCE)) };
  /** What the ticks show, `count` of them: the tab key reaches the focused one, else the current prompt's. */
  const ticksNow = (count: number): TickState => {
    const current = now().current();
    return { pointed: activeOf(count), seen: now().seen(), current, stop: get(focused) ?? Math.min(current, count - 1) };
  };
  /** The tick nearest the pointer's height on the strip. */
  const fromPointer = (strip: HTMLElement, event: MouseEvent) => {
    const box = strip.getBoundingClientRect();
    return tickNear(box.height <= 0 ? 0 : (event.clientY - box.top) / box.height, now().marks.length);
  };
  const jump = (index: number | undefined) => {
    const target = index === undefined ? undefined : now().marks[index];
    if (target !== undefined) now().onJump(target.key);
  };
  return h.nav
    .class("prompt-rail", props.room < RAIL_ROOM && "tucked")
    .attr("aria-label", "Prompts")
    .style({ "--room": `${props.room}px`, "--count": String(count) })
    .children(
      h.div.class("prompt-strip").children(
        h.button
          .class("prompt-step previous")
          .attr("aria-label", "Previous prompt")
          .prop("disabled", props.previous === undefined)
          .on("click", () => (jump(props.previous), undefined))
          .children(ChevronIcon(h)),
        h.div
          .class("prompt-hit")
          .attr("aria-hidden", "true")
          .onMount(
            ref<HTMLElement>((hit) => {
              const strip = hit.parentElement!;
              const move = (event: MouseEvent) => set(hovered, fromPointer(strip, event));
              const leave = () => set(hovered, undefined);
              // Going to a prompt leaves focus where the reader was typing.
              const down = (event: MouseEvent) => event.preventDefault();
              const click = (event: MouseEvent) => jump(fromPointer(strip, event));
              hit.addEventListener("mousemove", move);
              hit.addEventListener("mouseleave", leave);
              hit.addEventListener("mousedown", down);
              hit.addEventListener("click", click);
              return () => {
                hit.removeEventListener("mousemove", move);
                hit.removeEventListener("mouseleave", leave);
                hit.removeEventListener("mousedown", down);
                hit.removeEventListener("click", click);
              };
            }),
          ),
        h.div
          .class("prompt-ticks")
          .onMount(
            // The ticks' keys, focus, and clicks, heard here for all of them: a long thread has hundreds.
            ref<HTMLElement>((ticks) => {
              const tickOf = (event: Event) => [...ticks.children].indexOf(event.target as Element);
              const keydown = (event: KeyboardEvent) => {
                const index = tickOf(event);
                // With a modifier it is an app shortcut, not a move along the rail.
                if (index < 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                const total = now().marks.length;
                const keys: Record<string, number> = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: total - 1 };
                const to = keys[event.key];
                if (to === undefined) return;
                event.preventDefault();
                (ticks.children[Math.max(0, Math.min(total - 1, to))] as HTMLElement | undefined)?.focus();
              };
              const focusIn = (event: FocusEvent) => {
                const index = tickOf(event);
                if (index >= 0) set(focused, index);
              };
              const focusOut = (event: FocusEvent) => {
                if (tickOf(event) >= 0) set(focused, undefined);
              };
              const click = (event: MouseEvent) => {
                const index = tickOf(event);
                if (index >= 0) jump(index);
              };
              ticks.addEventListener("keydown", keydown);
              ticks.addEventListener("focusin", focusIn);
              ticks.addEventListener("focusout", focusOut);
              ticks.addEventListener("click", click);
              // What the ticks show, painted where it changes, and on all of them once they are drawn again (a prompt
              // added or gone): the ticks' draw leaves it alone.
              let painted: TickState | undefined;
              const paint = (whole: boolean) => {
                const state = ticksNow(ticks.children.length);
                paintTicks(ticks.children, state, whole ? undefined : painted);
                painted = state;
              };
              const stopPainting = root((dispose) => {
                effect(() => paint(false));
                return dispose;
              });
              const redrawn = new MutationObserver(() => paint(true));
              redrawn.observe(ticks, { childList: true });
              return () => {
                ticks.removeEventListener("keydown", keydown);
                ticks.removeEventListener("focusin", focusIn);
                ticks.removeEventListener("focusout", focusOut);
                ticks.removeEventListener("click", click);
                redrawn.disconnect();
                stopPainting();
              };
            }),
          )
          .children(
            RailTicks(h, {
              props: {
                prompts: promptsOf(
                  owned(model, "prompts", (): { list: readonly string[] } => ({ list: [] })),
                  props.marks,
                ),
              },
            }),
          ),
        h.button
          .class("prompt-step next")
          .attr("aria-label", "Next prompt")
          .prop("disabled", props.next === undefined)
          .on("click", () => (jump(props.next), undefined))
          .children(ChevronIcon(h)),
        shown === undefined || active === undefined
          ? null
          : h.div
              // Placed when it is: a card for another prompt, or under a strip that moved (the room beside the text, a
              // new prompt), or of other text, is a new card, placed anew.
              .key(`card:${active}:${props.room}:${count}:${shown.prompt.length}:${shown.reply.length}`)
              .class("prompt-card")
              .attr("aria-hidden", "true")
              .onMount(ref<HTMLElement>((card) => placeCard(card, active, count)))
              .children(
                h.div.class("prompt-card-prompt tw:truncate").children(shown.prompt),
                shown.reply ? h.div.class("prompt-card-reply").children(shown.reply) : null,
              ),
      ),
    );
});

/**
 * A tick per prompt, drawn again only when the prompts change (one added, gone, or edited), not as the reader scrolls
 * or streams a reply: a long thread has hundreds. Each starts plain, and `paintTicks` gives it the rest.
 */
const RailTicks = view<{ readonly prompts: readonly string[] }>("PromptRailTicks", (h, { prompts }) =>
  prompts.map((prompt, index) => h.button.class("prompt-tick").attr("aria-label", `Prompt ${index + 1} of ${prompts.length}: ${prompt}`)),
);

/** The marks' prompts: the list `kept` from the last draw while they read the same, so the ticks are not drawn again. */
function promptsOf(kept: { list: readonly string[] }, marks: readonly PromptMark[]): readonly string[] {
  if (kept.list.length !== marks.length || marks.some((mark, index) => mark.prompt !== kept.list[index])) kept.list = marks.map((mark) => mark.prompt);
  return kept.list;
}

/**
 * Paints `state` on `ticks`: on those that may differ from what `from` painted (`ticksChanged`), or on all. Each is
 * written only where it differs. A tick near none pointed at has no `--scale` of its own, so it is styled as the rest
 * are, not anew.
 */
function paintTicks(ticks: HTMLCollection, state: TickState, from: TickState | undefined) {
  const paintOne = (index: number) => {
    const tick = ticks[index] as HTMLElement;
    const look = tickLook(index, state);
    if (tick.classList.contains("pointed") !== look.pointed) tick.classList.toggle("pointed", look.pointed);
    if (tick.classList.contains("seen") !== look.seen) tick.classList.toggle("seen", look.seen);
    const scale = look.scale === TICK_SCALE_REST ? "" : String(look.scale);
    if (tick.style.getPropertyValue("--scale") !== scale) {
      if (scale === "") tick.style.removeProperty("--scale");
      else tick.style.setProperty("--scale", scale);
    }
    const tabIndex = look.stop ? 0 : -1;
    if (tick.tabIndex !== tabIndex || !tick.hasAttribute("tabindex")) tick.tabIndex = tabIndex;
    if (look.current !== tick.hasAttribute("aria-current")) {
      if (look.current) tick.setAttribute("aria-current", "location");
      else tick.removeAttribute("aria-current");
    }
  };
  if (from === undefined) for (let index = 0; index < ticks.length; index++) paintOne(index);
  else for (const index of ticksChanged(from, state, ticks.length)) paintOne(index);
}

/**
 * The card's middle is level with its tick unless that takes it out of the chat view, and it is no larger than the
 * view leaves.
 */
function placeCard(card: HTMLElement, index: number, count: number) {
  const strip = card.parentElement;
  const rail = strip?.parentElement;
  if (strip === null || strip === undefined || rail === null || rail === undefined) return;
  const view = rail.getBoundingClientRect();
  const box = strip.getBoundingClientRect();
  card.style.maxWidth = `${Math.max(0, view.right - card.getBoundingClientRect().left - CARD_INSET)}px`;
  card.style.maxHeight = `${Math.max(0, view.height - 2 * CARD_INSET)}px`;
  const top = cardTop(box.top + (tickAt(index, count) / 100) * box.height, card.offsetHeight, view, CARD_INSET);
  card.style.top = `${top - box.top}px`;
}
