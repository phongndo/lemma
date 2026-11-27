import { CheckIcon, ChevronDownIcon, SkipIcon, XIcon } from "@lemma/look";
import { latest, owned, ref, view, watch } from "@lemma/web";
import type { Asking } from "./asking.ts";
import { answerOf, describeAnswer, emptyDraft } from "./draft.ts";
import { displayLabel } from "./questions.ts";

/** A field the person types in, empty or not: the banner never takes the focus from one, so a digit meant for it picks nothing. */
const editable = (element: Element | null): boolean =>
  element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement || (element instanceof HTMLElement && element.isContentEditable);

export interface QuestionCardProps {
  readonly asking: Asking;
  readonly release: () => void;
  readonly focusComposer: () => void;
}

/** What a card keeps apart from its draws: its element, and whether the question shown next takes the focus. */
interface Held {
  card: HTMLElement | undefined;
  refocus: boolean;
}

/**
 * The agent's open questions, just above the composer's text box in the completion menu's look (the shared `.menu-*`
 * rows): one question at a time, with tabs and a review when there are several. Picking answers; the composer's text
 * box is the person's own answer, or a note on their pick.
 * Escape, or the chevron, gives the composer back (`release`), discarding nothing: a message sent then answers as a
 * reply. Draw one for each call (`key`): its focus and keys are that call's.
 */
export const QuestionCard = view<QuestionCardProps>("QuestionCard", (h, props, model) => {
  const asking = props.asking;
  const now = latest(model, "props", props);
  const held = owned<Held>(model, "held", () => ({ card: undefined, refocus: false }));
  const questions = asking.open.questions;
  const count = questions.length;
  const several = count > 1;

  const focusOption = (index: number) => {
    asking.setActive(index);
    held.card?.querySelector<HTMLElement>(`[data-option="${index}"]`)?.focus();
  };
  /** The option the keys reach the options at: the highlighted one, else the first. */
  const landing = () => asking.active() ?? 0;
  /**
   * Another question shows (each drawn anew, by its tab): when the focus was in the banner as the tab changed, it goes
   * to the question's option, or for the review to the text box, where Enter submits.
   */
  const shown = ref<HTMLElement>(() => {
    if (!held.refocus) return;
    held.refocus = false;
    if (asking.question() === undefined) now().focusComposer();
    else focusOption(landing());
  });
  const letGo = () => {
    now().release();
    now().focusComposer();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      letGo();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const current = asking.question();
    const digit = /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : undefined;
    if (current !== undefined && digit !== undefined && digit < current.options.length) {
      event.preventDefault();
      focusOption(digit);
      asking.choose(digit);
    } else if (event.key.length === 1 && event.key !== " " && digit === undefined) {
      // Typing on an option writes the person's own answer: the composer takes the focus, and with it the key.
      now().focusComposer();
    } else if (current !== undefined && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const length = current.options.length;
      const at = asking.active();
      focusOption(at === undefined ? (event.key === "ArrowDown" ? 0 : length - 1) : (at + (event.key === "ArrowDown" ? 1 : length - 1)) % length);
    } else if (several && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      asking.goTo(asking.tab() + (event.key === "ArrowRight" ? 1 : -1));
    }
  };

  // Whether the focus was in the banner is read as the tab changes, before the draw that follows removes the option it
  // was on.
  owned(model, "refocus", () => watch(asking.tab, () => (held.refocus = held.card?.contains(document.activeElement) === true), { defer: true }));

  const answered = (index: number) => answerOf(asking.drafts()[index] ?? emptyDraft) !== undefined;
  const current = asking.question();
  const tab = asking.tab();

  return h.section
    .class("ask")
    .attr("aria-label", "The agent's questions")
    .onMount(
      ref<HTMLElement>((card) => {
        held.card = card;
        card.addEventListener("keydown", onKeyDown);
        // Shown while no field has the focus (the person took the box, say): an option takes it, ready for a key.
        if (!editable(document.activeElement)) queueMicrotask(() => focusOption(landing()));
        return () => {
          card.removeEventListener("keydown", onKeyDown);
          held.card = undefined;
        };
      }),
    )
    .children(
      h.header.class("ask-head").children(
        several
          ? h.div
              .class("ask-tabs")
              .attrs({ role: "tablist", "aria-label": "Questions" })
              .children(
                ...questions.map((entry, index) =>
                  h.button
                    .class("ask-tab")
                    .attrs({
                      type: "button",
                      role: "tab",
                      "aria-selected": String(tab === index),
                      "data-done": String(answered(index)),
                      title: entry.question,
                    })
                    .on("click", () => (asking.goTo(index), undefined))
                    .children(answered(index) ? CheckIcon(h) : null, entry.header),
                ),
                h.button
                  .class("ask-tab")
                  .attrs({ type: "button", role: "tab", "aria-selected": String(tab === count) })
                  .on("click", () => (asking.goTo(count), undefined))
                  .children("Review"),
              )
          : h.span.class("ask-title").children(questions[0]!.header),
        h.span.class("spacer"),
        current !== undefined
          ? h.button
              .class("icon-button ask-head-button")
              .attrs({ type: "button", "aria-label": "Skip this question", "data-tip": "Skip: leave this one to the agent" })
              .prop("disabled", asking.closed())
              .on("click", () => (asking.skip(), undefined))
              .children(SkipIcon(h))
          : null,
        h.button
          .class("icon-button ask-head-button")
          .attrs({ type: "button", "aria-label": "Hide the questions", "data-tip": "Hide, to write a message instead (Esc)" })
          .on("click", () => (letGo(), undefined))
          .children(ChevronDownIcon(h)),
        h.button
          .class("icon-button ask-head-button")
          .attrs({ type: "button", "aria-label": "Dismiss the questions", "data-tip": "Dismiss: answer none, leave them all to the agent" })
          .prop("disabled", asking.closed())
          .on("click", () => (asking.dismiss(), undefined))
          .children(XIcon(h)),
      ),
      current === undefined
        ? h.ol
            .key("review")
            .class("ask-review")
            .attr("aria-label", "Your answers")
            .onMount(shown)
            .children(
              questions.map((entry, index) => {
                const answer = answerOf(asking.drafts()[index] ?? emptyDraft);
                return h.li(
                  h.button
                    .class("menu-item ask-review-row")
                    .attr("type", "button")
                    .on("click", () => (asking.goTo(index), undefined))
                    .children(
                      h.span.class("ask-review-question").children(entry.question),
                      h.span
                        .class("ask-review-answer")
                        .attr("data-empty", String(answer?.kind !== "answered"))
                        .children(describeAnswer(answer)),
                    ),
                );
              }),
            )
        : h.div
            .key(`question-${tab}`)
            .class("ask-body")
            .onMount(shown)
            .children(
              h.div.class("ask-main").children(
                h.p
                  .class("ask-question")
                  .attr("id", `ask-q-${asking.open.toolCallId}`)
                  .children(current.question, current.multiSelect === true ? h.span.class("muted small").children(" Pick any.") : null),
                h.div
                  .class("ask-options")
                  .attrs({ role: current.multiSelect === true ? "group" : "radiogroup", "aria-labelledby": `ask-q-${asking.open.toolCallId}` })
                  .children(
                    current.options.map((option, index) => {
                      const label = displayLabel(option.label);
                      const picked = asking.draft().picked.includes(option.label);
                      return h.button
                        .class("menu-item ask-option")
                        .attrs({
                          type: "button",
                          role: current.multiSelect === true ? "checkbox" : "radio",
                          "aria-checked": String(picked),
                          "data-option": String(index),
                          "data-active": String(asking.active() === index),
                          "data-quick-key": String(index + 1),
                          title: option.description,
                          tabindex: landing() === index ? "0" : "-1",
                        })
                        .on("focus", () => (asking.setActive(index), undefined))
                        .on("mouseenter", () => (asking.setActive(index), undefined))
                        .on("click", () => (asking.choose(index), undefined))
                        .children(
                          h.span
                            .class("ask-mark")
                            .attrs({ "data-multi": String(current.multiSelect === true), "aria-hidden": "true" })
                            .children(picked && current.multiSelect === true ? CheckIcon(h) : null),
                          h.span.class("menu-label").children(label.text),
                          label.recommended ? h.span.class("tag ask-recommended").children("Recommended") : null,
                          option.description ? h.span.class("menu-hint").children(option.description) : null,
                        );
                    }),
                  ),
              ),
            ),
    );
});
