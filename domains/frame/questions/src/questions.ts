import type { InteractionRequest } from "@lemma/contracts";
import { focusStep } from "@lemma/web/keys";
import { fieldText, get, latest, local, peek, ref, set, textValue, view } from "@lemma/web";
import type { Content, InteractionsService, LiveH } from "@lemma/web";
import { ConfigForm, Dialog } from "@lemma/look";

type Of<T extends InteractionRequest["type"]> = Extract<InteractionRequest, { type: T }>;

interface QuestionProps<T extends InteractionRequest["type"]> {
  readonly interactions: InteractionsService;
  readonly request: Of<T>;
}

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
  children: Content,
): Content =>
  Dialog(h, {
    title: props.request.title,
    onClose: () => props.interactions.dismiss(props.request.id),
    footer: [
      h.button
        .class("button")
        .attr("type", "button")
        .on("click", () => (props.interactions.dismiss(props.request.id), undefined))
        .children("Cancel"),
      h.button
        .class("button button-primary")
        .attrs({ type: "button", "data-tip": props.why })
        .prop("disabled", props.blocked)
        .on("click", () => (props.submit(), undefined))
        .children("Submit"),
    ],
    children,
  });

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
      })
      .prop(textValue, fieldText(get(value)))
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

const Confirm = view<QuestionProps<"confirm">>("Confirm", (h, props) =>
  Dialog(h, {
    title: props.request.title,
    onClose: () => props.interactions.dismiss(props.request.id),
    footer: [
      h.button
        .class("button")
        .on("click", () => (props.interactions.answer(props.request.id, { type: "confirm", value: false }), undefined))
        .children("No"),
      h.button
        .class("button button-primary")
        .attr("data-autofocus", "")
        .on("click", () => (props.interactions.answer(props.request.id, { type: "confirm", value: true }), undefined))
        .children("Yes"),
    ],
    children: props.request.detail ? h.p.class("dialog-detail").children(props.request.detail) : null,
  }),
);

/** Moves focus between the choices with the arrow keys (`focusStep`). */
const choiceKeys = (event: KeyboardEvent) => {
  if (focusStep(event.currentTarget as HTMLElement, ".choice", event.key) !== undefined) event.preventDefault();
};

const Select = view<QuestionProps<"select">>("Select", (h, props) => {
  const pick = (value: string) => props.interactions.answer(props.request.id, { type: "select", value });
  return Dialog(h, {
    title: props.request.title,
    onClose: () => props.interactions.dismiss(props.request.id),
    children: [
      props.request.detail ? h.p.class("dialog-detail").children(props.request.detail) : null,
      h.div
        .class("choices")
        .attr("role", "listbox")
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
              .on("click", () => (pick(option.value), undefined))
              .children(
                h.span.class("choice-label").children(option.label),
                option.description ? h.span.class("choice-desc").children(option.description) : null,
              ),
          ),
        ),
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
 * The oldest open question from the host; answering or dismissing reveals the next. A view that claims questions (the
 * palette, the Providers page) shows those itself. Each question is drawn fresh, keyed by its id, so what one typed
 * does not carry over to the next.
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
