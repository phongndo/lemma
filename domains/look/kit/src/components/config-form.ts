import { get, latest, local, peek, ref, set, view } from "@lemma/web";
import type { ConfigField } from "@lemma/contracts";
import { configEdit, configText, Toggle } from "@lemma/look";
import type { ConfigFormProps } from "@lemma/look";
import { errorMessage } from "@lemma/contracts";

/**
 * What was typed or picked in each field, over the value it was typed over (`base`): it shows until a draw finds that
 * value changed, and is gone from then on, as a field the browser keeps would show the new value. Effect UI writes a
 * field's value back after each edit, so what is typed is kept here.
 */
type Drafts = Map<string, { readonly text: string; readonly base: string }>;

/**
 * A plugin's settings, projected from its config Schema: a control per
 * field, saved one field at a time (`null` unsets a field, back to its
 * default). Nested fields are edited in the config file; secrets are never
 * shown, only replaced. While a field saves, or the caller says `disabled`,
 * its controls refuse edits but stay enabled (`aria-disabled`, a text field
 * read-only): disabling the control that has focus would drop it to the page,
 * out of a question's dialog too.
 */
export const ConfigForm = view<ConfigFormProps>("ConfigForm", (h, props, model) => {
  const saving = local<string | undefined>(model, "saving", undefined);
  const errors = local<Readonly<Record<string, string>>>(model, "errors", {});
  const drafts = peek(local<Drafts>(model, "drafts", () => new Map()));
  // Counts edits, so the form draws again with what was typed.
  const edits = local(model, "edits", 0);
  const now = latest(model, "props", props);
  /** Edits are refused now: a field saves, or the caller says so. Read in handlers, which run after the draw. */
  const refusing = () => now().disabled === true || peek(saving) !== undefined;
  const valueOf = (field: ConfigField) => now().config?.values[field.key];
  const value = (field: ConfigField) => props.config?.values[field.key];
  // `onSave` is the caller's: what it rejects with is the field's error, not this form's fault, so the save handles its
  // own outcome and hands back nothing to wait for.
  const save = (field: ConfigField, next: unknown): void => {
    if (refusing()) return;
    set(errors, (all) => ({ ...all, [field.key]: "" }));
    set(saving, field.key);
    let saved: Promise<void>;
    try {
      saved = now().onSave({ [field.key]: next });
    } catch (error) {
      saved = Promise.reject(error);
    }
    saved.catch((error: unknown) => set(errors, (all) => ({ ...all, [field.key]: errorMessage(error) }))).finally(() => set(saving, undefined));
  };
  /** Text typed into a field: parsed as its type, saved when it changed, unset when cleared. */
  const commit = (key: string, text: string) => {
    const field = now().fields.find((each) => each.key === key);
    if (field === undefined) return;
    const edit = configEdit(field, valueOf(field), text);
    if (edit === undefined) return;
    if ("error" in edit) set(errors, (all) => ({ ...all, [field.key]: edit.error }));
    else save(field, edit.value);
  };
  get(edits);
  const draft = (key: string, base: string) => {
    const typed = drafts.get(key);
    if (typed === undefined) return base;
    if (typed.base === base) return typed.text;
    drafts.delete(key);
    return base;
  };
  const keep = (key: string, base: string, text: string) => {
    drafts.set(key, { text, base });
    set(edits, (count) => count + 1);
  };
  const resettable = (field: ConfigField) =>
    !field.secret && field.type !== "other" && value(field) !== undefined && JSON.stringify(value(field)) !== JSON.stringify(field.default);
  const busy = props.disabled === true || get(saving) !== undefined;
  const allErrors = get(errors);

  const textInput = (field: ConfigField) => {
    const base = field.secret ? "" : configText(value(field));
    return h.input
      .attrs({
        id: `config-${field.key}`,
        class: "field",
        type: field.secret ? "password" : field.type === "number" || field.type === "integer" ? "number" : "text",
        autocomplete: "off",
        spellcheck: "false",
        placeholder: field.secret
          ? props.config?.secretsSet.includes(field.key)
            ? "Set · type to replace"
            : "Not set"
          : field.default === undefined
            ? field.type === "strings"
              ? "Comma-separated"
              : "Not set"
            : configText(field.default),
        readonly: busy ? "" : undefined,
        "aria-disabled": busy ? "true" : undefined,
      })
      .prop("value", draft(field.key, base))
      .on("input", ({ value: text }) => (keep(field.key, base, text), undefined))
      .onMount(
        ref<HTMLInputElement>((input) => {
          const keydown = (event: KeyboardEvent) => {
            if (event.key === "Enter") input.blur();
          };
          const blur = () => commit(field.key, input.value);
          input.addEventListener("keydown", keydown);
          input.addEventListener("blur", blur);
          return () => {
            input.removeEventListener("keydown", keydown);
            input.removeEventListener("blur", blur);
          };
        }),
      );
  };

  const control = (field: ConfigField) => {
    if (field.type === "boolean")
      return Toggle(h, { label: field.title, checked: value(field) === true, onChange: (checked) => save(field, checked) }, { key: `config.${field.key}` });
    if (field.type === "enum") {
      const base = configText(value(field));
      return h.select
        .attrs({ id: `config-${field.key}`, class: "field", "aria-disabled": busy ? "true" : undefined })
        .prop("value", draft(field.key, base))
        .on("change", ({ value: picked }) => {
          // Refused, the select shows its value again: the host puts back what the form did not follow.
          if (refusing()) return undefined;
          keep(field.key, base, picked);
          save(field, picked);
          return undefined;
        })
        .children(
          value(field) === undefined ? h.option.key("").attr("value", "").children("Not set") : null,
          (field.options ?? []).map((option) => h.option.key(option).attr("value", option).children(option)),
        );
    }
    if (field.type === "other") return h.span.class("muted small").children(props.file === undefined ? "Not editable here" : `Edit in ${props.file}`);
    return textInput(field);
  };

  return h.div
    .class("config-form")
    .attr("aria-busy", busy ? "true" : undefined)
    .children(
      props.fields.map((field) =>
        h.div
          .key(field.key)
          .class("config-field")
          .children(
            h.div
              .class("config-text")
              .children(
                h.label.class("config-title").attr("for", `config-${field.key}`).children(field.title, h.span.class("config-key").children(field.key)),
                field.description ? h.span.class("config-desc").children(field.description) : null,
                allErrors[field.key] ? h.span.class("config-error").children(allErrors[field.key]) : null,
              ),
            h.div.class("config-control").children(
              control(field),
              resettable(field)
                ? h.button
                    .class("link-button small")
                    .attrs({
                      "data-tip": field.default === undefined ? "Unset" : `Back to ${configText(field.default)}`,
                      "aria-disabled": busy ? "true" : undefined,
                    })
                    .on("click", () => (save(field, null), undefined))
                    .children("Reset")
                : null,
            ),
          ),
      ),
      props.file ? h.p.class("config-note muted small").children("Saved to ", props.file, ".") : null,
    );
});
