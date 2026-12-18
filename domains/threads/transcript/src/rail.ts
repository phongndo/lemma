import { TICK_SCALE_REST, cardTop, tickAt, tickNear, tickScale } from "./prompt-rail.ts";
import type { PromptMark } from "@lemma/threads";
import { get, latest, local, ref, set, view } from "@lemma/web";
import { ChevronIcon, markdownText } from "@lemma/look";

/** With less space than this beside the transcript's text, the prompt rail shows only while pointed at or focused. */
const RAIL_ROOM = 48;
/** How much of an answer the card reads: more than its three lines hold. */
const PREVIEW_SOURCE = 2000;
/** The card keeps this far inside the chat view. */
const CARD_INSET = 8;

export interface PromptRailProps {
  readonly marks: readonly PromptMark[];
  /** The index of the prompt being read. */
  readonly current: number;
  /** Where the previous and next buttons go. */
  readonly previous: number | undefined;
  readonly next: number | undefined;
  /** The indices of the first and last prompts whose turns are in view. */
  readonly seen: { readonly first: number; readonly last: number } | undefined;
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
 * with the middle of the chat view, as far as it leaves room.
 */
export const PromptRail = view<PromptRailProps>("PromptRail", (h, props, model) => {
  const now = latest(model, "props", props);
  const hovered = local<number | undefined>(model, "hovered", undefined);
  const focused = local<number | undefined>(model, "focused", undefined);
  const count = props.marks.length;
  /** The prompt the card shows: the one pointed at, else the one focused. */
  const index = get(hovered) ?? get(focused);
  const active = index !== undefined && index < count ? index : undefined;
  const mark = active === undefined ? undefined : props.marks[active]!;
  const shown = mark === undefined ? undefined : { prompt: mark.prompt, reply: markdownText(mark.reply.slice(0, PREVIEW_SOURCE)) };
  const scaled = (index: number) => {
    const scale = tickScale(index, active);
    return scale === TICK_SCALE_REST ? undefined : String(scale);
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
  /** The tick the tab key reaches: the focused one, else the current prompt's. */
  const stop = get(focused) ?? Math.min(props.current, count - 1);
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
              return () => {
                ticks.removeEventListener("keydown", keydown);
                ticks.removeEventListener("focusin", focusIn);
                ticks.removeEventListener("focusout", focusOut);
                ticks.removeEventListener("click", click);
              };
            }),
          )
          .children(
            props.marks.map((mark, index) =>
              h.button
                .class(
                  "prompt-tick",
                  active === index && "pointed",
                  props.seen !== undefined && index >= props.seen.first && index <= props.seen.last && "seen",
                )
                // Placed by the strip (chat.css), and as long as the rest unless near the one pointed at: a tick
                // with no style of its own is styled as the others are, not anew.
                .style({ "--scale": scaled(index) })
                .attrs({
                  tabindex: stop === index ? "0" : "-1",
                  "aria-label": `Prompt ${index + 1} of ${count}: ${mark.prompt}`,
                  "aria-current": index === props.current ? "location" : undefined,
                }),
            ),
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
