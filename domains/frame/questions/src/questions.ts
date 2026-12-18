import type { InteractionRequest } from "@lemma/contracts";
import { focusStep } from "@lemma/web/keys";
import { get, latest, local, peek, ref, set, view } from "@lemma/web";
import type { Content, InteractionsService, LiveH, QuestionState } from "@lemma/web";
import { ConfigForm, Dialog } from "@lemma/look";

type Of<T extends InteractionRequest["type"]> = Extract<InteractionRequest, { type: T }>;

interface QuestionProps<T extends InteractionRequest["type"]> {
  readonly interactions: InteractionsService;
  readonly request: Of<T>;
}

/** One child of what a dialog draws, which a list of them holds. */
type Child = Exclude<Content, readonly unknown[]>;

/** A reply to the question is on its way: its controls wait, still focusable, and take no other. */
const sending = (state: QuestionState): boolean => state._tag === "Answering" || state._tag === "Dismissing";

/** Under a question: that its reply is on its way, or why the host refused it, to answer again. */
const replyStatus = (h: LiveH, state: QuestionState): Child => {
  switch (state._tag) {
    case "Open":
      return null;
    case "Answering":
      return h.p.class("question-status muted small").attr("role", "status").children("Sending…");
    case "Dismissing":
      return h.p.class("question-status muted small").attr("role", "status").children("Cancelling…");
    case "Failed":
      return h.p.class("question-status tw:text-err small").attr("role", "alert").children(state.error);
  }
};

/** A question's button: while a reply is on its way, marked disabled but kept focusable, so focus stays in the dialog. */
const replyButton = (
  h: LiveH,
  state: QuestionState,
  button: { readonly label: string; readonly run: () => void; readonly primary?: boolean; readonly autofocus?: boolean },
) =>
  h.button
    .class("button", button.primary === true && "button-primary")
    .attrs({ type: "button", "aria-disabled": sending(state) ? "true" : undefined, "data-autofocus": button.autofocus === true ? "" : undefined })
    .on("click", () => (sending(state) ? undefined : (button.run(), undefined)))
    .children(button.label);

/** A question's dialog with Cancel, which dismisses it, and Submit, disabled while it cannot be sent (`blocked`, its tip saying why). */
const SubmitDialog = (
  h: LiveH,
  props: {
    readonly interactions: InteractionsService;
    readonly request: InteractionRequest;
    readonly blocked: boolean;
    readonly why?: string | undefined;
    readonly submit: () => void;
  },
  children: readonly Child[],
): Content => {
  const state = props.interactions.state(props.request.id);
  return Dialog(h, {
    title: props.request.title,
    onClose: () => props.interactions.dismiss(props.request.id),
    footer: [
      replyButton(h, state, { label: "Cancel", run: () => props.interactions.dismiss(props.request.id) }),
      h.button
        .class("button button-primary")
        .attrs({ type: "button", "data-tip": props.why, "aria-disabled": sending(state) ? "true" : undefined })
        .prop("disabled", props.blocked)
        .on("click", () => (sending(state) ? undefined : (props.submit(), undefined)))
        .children("Submit"),
    ],
    children: [...children, replyStatus(h, state)],
  });
};

const Ask = view<QuestionProps<"ask">>("Ask", (h, props, model) => {
  const now = latest(model, "props", props);
  const value = local(model, "value", "");
  const submit = () => now().interactions.answer(now().request.id, { type: "ask", value: peek(value) });
  return SubmitDialog(h, { interactions: props.interactions, request: props.request, blocked: get(value) === "", submit }, [
    h.input
      .class("field")
      .attrs({
        "data-autofocus": "",
        type: props.request.secret ? "password" : "text",
        autocomplete: props.request.secret ? "off" : "on",
        placeholder: props.request.placeholder ?? "",
        // What was sent stays as it was until the host takes it, or refuses it.
        readonly: sending(props.interactions.state(props.request.id)) ? "" : undefined,
      })
      .prop("value", get(value))
      .on("input", ({ value: typed }) => (set(value, typed), undefined))
      .onMount(
        ref<HTMLInputElement>((input) => {
          const keydown = (event: KeyboardEvent) => {
            if (event.key === "Enter" && peek(value) !== "") {
              event.preventDefault();
              submit();
            }
          };
          input.addEventListener("keydown", keydown);
          return () => input.removeEventListener("keydown", keydown);
        }),
      ),
    props.request.secret ? h.p.class("muted small").children("Sent to the host and stored in its credential store; never shown again.") : null,
  ]);
});

const Confirm = view<QuestionProps<"confirm">>("Confirm", (h, props) => {
  const state = props.interactions.state(props.request.id);
  const answer = (value: boolean) => props.interactions.answer(props.request.id, { type: "confirm", value });
  return Dialog(h, {
    title: props.request.title,
    onClose: () => props.interactions.dismiss(props.request.id),
    footer: [
      replyButton(h, state, { label: "No", run: () => answer(false) }),
      replyButton(h, state, { label: "Yes", run: () => answer(true), primary: true, autofocus: true }),
    ],
    children: [props.request.detail ? h.p.class("dialog-detail").children(props.request.detail) : null, replyStatus(h, state)],
  });
});

/** Moves focus between the choices with the arrow keys (`focusStep`). */
const choiceKeys = (event: KeyboardEvent) => {
  if (focusStep(event.currentTarget as HTMLElement, ".choice", event.key) !== undefined) event.preventDefault();
};

const Select = view<QuestionProps<"select">>("Select", (h, props) => {
  const state = props.interactions.state(props.request.id);
  const pick = (value: string) => props.interactions.answer(props.request.id, { type: "select", value });
  return Dialog(h, {
    title: props.request.title,
    onClose: () => props.interactions.dismiss(props.request.id),
    children: [
      props.request.detail ? h.p.class("dialog-detail").children(props.request.detail) : null,
      h.div
        .class("choices")
        .attrs({ role: "listbox", "aria-disabled": sending(state) ? "true" : undefined })
        .onMount(
          ref<HTMLElement>((list) => {
            list.addEventListener("keydown", choiceKeys);
            return () => list.removeEventListener("keydown", choiceKeys);
          }),
        )
        .children(
          props.request.options.map((option, index) =>
            h.button
              .key(`${index}:${option.value}`)
              .class("choice")
              .attrs({ role: "option", "data-autofocus": index === 0 ? "" : undefined })
              .on("click", () => (sending(state) ? undefined : (pick(option.value), undefined)))
              .children(
                h.span.class("choice-label").children(option.label),
                option.description ? h.span.class("choice-desc").children(option.description) : null,
              ),
          ),
        ),
      replyStatus(h, state),
    ],
  });
});

/** Each field's default, which is what the asker gets for it unset: the form starts from them, so they show. */
const defaults = (fields: Of<"form">["fields"]): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    fields.flatMap((field) => (field.default === undefined || field.secret === true || field.type === "other" ? [] : [[field.key, field.default]])),
  );

/**
 * Several values at once, drawn as a plugin's settings are (`ConfigForm`), but as a question's fields: under its title,
 * without their config keys, each starting at its default. Each is kept here as it is set, and all are sent together. A
 * field the form needs and has no default for must be set first.
 */
const Form = view<QuestionProps<"form">>("Form", (h, props, model) => {
  const initial = local(model, "initial", () => defaults(props.request.fields));
  const values = local(model, "values", () => peek(initial));
  const missing = props.request.fields.filter((field) => !field.optional && get(values)[field.key] === undefined);
  return SubmitDialog(
    h,
    {
      interactions: props.interactions,
      request: props.request,
      blocked: missing.length > 0,
      why: missing.length > 0 ? `Needs ${missing.map((field) => field.title).join(", ")}` : undefined,
      submit: () => props.interactions.answer(props.request.id, { type: "form", value: peek(values) }),
    },
    [
      props.request.detail ? h.p.class("dialog-detail").children(props.request.detail) : null,
      h.div.class("question-form").children(
        ConfigForm(h, {
          fields: props.request.fields,
          config: { values: get(values), secretsSet: [] },
          // A field set to null is back to its default (unset when it has none).
          onSave: async (changed) => {
            set(values, (all) => {
              const next: Record<string, unknown> = { ...all };
              for (const [key, value] of Object.entries(changed)) {
                if (value !== null) next[key] = value;
                else if (peek(initial)[key] !== undefined) next[key] = peek(initial)[key];
                else delete next[key];
              }
              return next;
            });
          },
        }),
      ),
    ],
  );
});

/**
 * The oldest open question from the host; once the host takes its answer or dismissal, the next shows. While a reply is
 * on its way the question shows it pending, and a reply the host refused shows why, to answer again. A view that claims
 * questions (the palette, the Providers page) shows those itself. Each question is drawn fresh, keyed by its id, so
 * what one typed does not carry over to the next.
 */
export const InteractionModal = (interactions: InteractionsService) =>
  view("InteractionModal", (h) => {
    const request = interactions.open().find((open) => !interactions.claimed(open));
    if (request === undefined) return null;
    const key = `${request.type}:${request.id}`;
    switch (request.type) {
      case "ask":
        return Ask(h, { key, props: { interactions, request } });
      case "confirm":
        return Confirm(h, { key, props: { interactions, request } });
      case "select":
        return Select(h, { key, props: { interactions, request } });
      case "form":
        return Form(h, { key, props: { interactions, request } });
    }
  });
