import { CUSTOM_APIS, customProviderProblem } from "@lemma/llm/web";
import type { CustomProviderDraft } from "@lemma/llm/web";
import { Dialog, PlusIcon, Spinner, SvgDrop, svgSource } from "@lemma/look";
import { fieldText, get, local, set, textValue, view } from "@lemma/web";
import type { Content, WebPluginContext } from "@lemma/web";

export interface CustomProviderDialogProps {
  readonly add: (draft: CustomProviderDraft, key: string, logo: string | undefined) => Promise<boolean>;
  readonly onClose: () => void;
}

/**
 * Adding a provider of the user's: its endpoint, wire API, models, an optional key, and a logo. Closes once it is added
 * (and connected, with a key). Made with the plugin's handle, whose `action` the submit runs as.
 */
export const makeCustomProviderDialog = (plugin: WebPluginContext<any>) => {
  const submitting = plugin.action("add a custom provider", (submit: () => Promise<void>) => submit());
  return view<CustomProviderDialogProps>("CustomProviderDialog", (h, props, model) => {
    const busy = local(model, "busy", false);
    const name = local(model, "name", "");
    const baseUrl = local(model, "baseUrl", "");
    const api = local<CustomProviderDraft["api"]>(model, "api", "openai-completions");
    const modelIds = local(model, "modelIds", "");
    const key = local(model, "key", "");
    const logo = local<string | undefined>(model, "logo", undefined);
    const logoError = local<string | undefined>(model, "logoError", undefined);
    const draftOf = (): CustomProviderDraft => ({
      name: get(name),
      baseUrl: get(baseUrl),
      api: get(api),
      models: get(modelIds),
      hasKey: get(key) !== "",
    });
    const submit = async () => {
      if (customProviderProblem(draftOf()) !== undefined || get(busy)) return;
      set(busy, true);
      const ok = await props.add(draftOf(), get(key), get(logo)).finally(() => set(busy, false));
      if (ok) props.onClose();
    };
    const problem = customProviderProblem(draftOf());
    const touched = get(name) !== "" || get(baseUrl) !== "" || get(modelIds) !== "";
    const shownLogo = get(logo);
    const field = (label: string, input: Content) => h.label.class("custom-provider-field").children(h.span(label), input);
    return Dialog(h, {
      class: "connect custom-provider",
      label: "Add a custom provider",
      title: h.span.class("connect-title").children(
        h.span
          .class("custom-provider-mark")
          .attr("aria-hidden", "true")
          .children(shownLogo === undefined ? PlusIcon(h) : h.img.class("provider-logo").attrs({ src: svgSource(shownLogo), alt: "" })),
        h.span("Add a custom provider", h.span.class("connect-method").children("Any OpenAI-, Anthropic-, or Gemini-compatible endpoint")),
      ),
      onClose: () => {
        if (!get(busy)) props.onClose();
      },
      footer: [
        h.span.class("custom-provider-problem").children(touched ? (problem ?? "") : ""),
        h.button
          .class("button")
          .attr("type", "button")
          .prop("disabled", get(busy))
          .on("click", () => (props.onClose(), undefined))
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attrs({ type: "submit", form: "custom-provider-form" })
          .prop("disabled", problem !== undefined || get(busy))
          .children(get(busy) ? [Spinner(h), " Adding"] : "Add provider"),
      ],
      children: h.form
        .class("custom-provider-form")
        .attr("id", "custom-provider-form")
        .on("submit", () => (submitting(submit), undefined))
        .children(
          field(
            "Name",
            h.input
              .class("field")
              .attrs({ "data-autofocus": "", placeholder: "Ollama" })
              .prop(textValue, fieldText(get(name)))
              .on("input", ({ value }) => (set(name, value), undefined)),
          ),
          field(
            "Base URL",
            h.input
              .class("field")
              .attrs({
                spellcheck: "false",
                placeholder: "http://localhost:11434/v1",
              })
              .prop(textValue, fieldText(get(baseUrl)))
              .on("input", ({ value }) => (set(baseUrl, value), undefined)),
          ),
          h.label.class("custom-provider-field").children(
            h.span("API"),
            h.select
              .class("field")
              .prop("value", get(api))
              .on("change", ({ value }) => (set(api, value as CustomProviderDraft["api"]), undefined))
              .children(CUSTOM_APIS.map((option) => h.option.key(option.value).attr("value", option.value).children(option.label))),
          ),
          field(
            "Models",
            h.input
              .class("field")
              .attrs({
                spellcheck: "false",
                placeholder: "qwen3:8b, llama3.2",
              })
              .prop(textValue, fieldText(get(modelIds)))
              .on("input", ({ value }) => (set(modelIds, value), undefined)),
          ),
          h.label.class("custom-provider-field").children(
            h.span("API key"),
            h.input
              .class("field")
              .attrs({
                type: "password",
                autocomplete: "off",
                placeholder: "Optional; local servers need none",
              })
              .prop(textValue, fieldText(get(key)))
              .on("input", ({ value }) => (set(key, value), undefined)),
            h.small("Stored in the host's credential store, not in config."),
          ),
          h.div.class("custom-provider-field").children(
            h.span("Logo"),
            h.span.class("custom-provider-logo").children(
              SvgDrop(h, {
                class: "button small",
                tip: "Choose an SVG, or drop one here",
                onSvg: (svg) => set(logo, svg),
                onProblem: (found) => set(logoError, found),
                children: shownLogo === undefined ? "Choose SVG…" : "Change…",
              }),
              shownLogo === undefined
                ? null
                : h.button
                    .class("link-button")
                    .attr("type", "button")
                    .on("click", () => (set(logo, undefined), undefined))
                    .children("Remove"),
              h.small(get(logoError) ?? "Optional; shown beside its name"),
            ),
          ),
        ),
    });
  });
};
