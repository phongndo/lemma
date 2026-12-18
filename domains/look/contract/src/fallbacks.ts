import type { ConfigField } from "@lemma/contracts";
import { errorMessage } from "@lemma/contracts";
import { get, latest, local, ref, set, view } from "@lemma/web";
import { configEdit, configText } from "./config.ts";
import type { ConfigFormProps, IconName, IconProps, PopoverProps, SearchFieldProps, SegmentedProps, ToggleProps } from "./parts.ts";

/*
 * The fallbacks `ui/contracts.ts` declares with its parts (which parts have
 * one, and why, is said there). Each is native markup with no styling beyond
 * the foundation's base styles, and draws no component or part
 * (`check-boundaries` holds this file and the contracts to that).
 */

/** A checkbox. It shows the value it is given, not the click: a change may not take (a confirmation asked first, a failure). */
export const ToggleFallback = view<ToggleProps>("ToggleFallback", (h, props) =>
  h.input
    .attrs({ type: "checkbox", "aria-label": props.label })
    .prop("checked", props.checked)
    .prop("disabled", props.disabled === true)
    .on("change", ({ checked }) => (props.onChange(checked), undefined)),
);

/** A search input, then the page's controls. Escape with text in it clears it, and goes no further. */
export const SearchFieldFallback = view<SearchFieldProps>("SearchFieldFallback", (h, props, model) => {
  const now = latest(model, "props", props);
  return h.div(
    h.input
      .attrs({ type: "search", placeholder: props.placeholder, "aria-label": props.label })
      .prop("value", props.value)
      .on("input", ({ value }) => (props.onInput(value), undefined))
      .onMount(
        ref<HTMLInputElement>((input) => {
          now().ref?.(input);
          const keydown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && input.value !== "") {
              event.preventDefault();
              event.stopPropagation();
              now().onInput("");
            } else now().onKeyDown?.(event);
          };
          input.addEventListener("keydown", keydown);
          return () => input.removeEventListener("keydown", keydown);
        }),
      ),
    props.children,
  );
});

let popovers = 0;

/**
 * A button and its menu as the browser's own popover, which a click outside or Escape closes, placed where the browser
 * places one; its items draw while it is open. Its controller, handed out once, reads the props of the latest draw.
 */
export const PopoverFallback = view<PopoverProps>("PopoverFallback", (h, props, model) => {
  const now = latest(model, "props", props);
  const id = local(model, "id", () => `popover-fallback-${++popovers}`);
  const open = local(model, "open", false);
  const menu = local<HTMLElement | undefined>(model, "menu", undefined);
  return [
    h.button
      .attrs({ type: "button", popovertarget: get(id), "aria-label": props.label, "aria-haspopup": "menu", "aria-expanded": String(get(open)) })
      .prop("disabled", props.disabled === true)
      .children(props.trigger),
    h.div
      .attrs({ id: get(id), popover: "auto", role: "menu" })
      .on("toggle", ({ newState }) => {
        const shown = newState === "open";
        if (shown) props.onOpen?.();
        set(open, shown);
        return undefined;
      })
      .onMount(
        ref<HTMLElement>((element) => {
          set(menu, element);
          props.controller?.({ open: () => (now().disabled === true ? undefined : element.showPopover()), close: () => element.hidePopover() });
        }),
      )
      .children(get(open) ? props.children(h, () => get(menu)?.hidePopover()) : null),
  ];
});

/** A select of the options. Like the toggle, it shows the value it is given, not the choice. */
export const SegmentedFallback = view<SegmentedProps>("SegmentedFallback", (h, props) =>
  h.select
    .attr("aria-label", props.label)
    .prop("value", props.value)
    .on("change", ({ value }) => (props.onChange(value), undefined))
    .children(props.options.map((option) => h.option.key(option.value).attr("value", option.value).children(option.label))),
);

/**
 * A text input per setting, read as `lemma plugins config` reads it (`configEdit`):
 * saved when it changes, unset when cleared, and refused, saying why, when it
 * is not of the setting's type. Settings a form does not edit are left to the
 * config file.
 */
export const ConfigFormFallback = view<ConfigFormProps>("ConfigFormFallback", (h, props, model) => {
  const now = latest(model, "props", props);
  const value = (field: ConfigField) => props.config?.values[field.key];
  const commit = (key: string, input: HTMLInputElement) => {
    const current = now();
    if (current.disabled === true) return;
    const field = current.fields.find((each) => each.key === key);
    if (field === undefined) return;
    const edit = configEdit(field, current.config?.values[field.key], input.value);
    if (edit === undefined) return;
    const refuse = (error: string) => {
      input.setCustomValidity(error);
      input.reportValidity();
    };
    if ("error" in edit) refuse(edit.error);
    else current.onSave({ [field.key]: edit.value }).catch((error: unknown) => refuse(errorMessage(error)));
  };
  return h.div(
    props.fields
      .filter((field) => field.type !== "other")
      .map((field) =>
        h.p.key(field.key).children(
          h.label(
            `${field.title} `,
            h.input
              .attrs({
                type: field.secret ? "password" : "text",
                autocomplete: "off",
                placeholder: field.secret ? (props.config?.secretsSet.includes(field.key) ? "Set" : "Not set") : configText(field.default),
                // Read-only, not disabled, which would drop the focus to the page.
                readonly: props.disabled === true ? "" : undefined,
                "aria-disabled": props.disabled === true ? "true" : undefined,
              })
              // Its default value, not a controlled one: what is typed stays until it is committed, and refused.
              .attr("value", field.secret ? "" : configText(value(field)))
              .onMount(
                ref<HTMLInputElement>((input) => {
                  const clear = () => input.setCustomValidity("");
                  const change = () => commit(field.key, input);
                  input.addEventListener("input", clear);
                  input.addEventListener("change", change);
                  return () => {
                    input.removeEventListener("input", clear);
                    input.removeEventListener("change", change);
                  };
                }),
              ),
          ),
        ),
      ),
    props.file === undefined ? null : h.p(`Saved to ${props.file}, where any other setting is edited.`),
  );
});

/** Glyphs from the blocks system fonts cover: Latin, punctuation, arrows, math operators, geometric shapes, and the stars. */
const GLYPHS: Readonly<Record<IconName, string>> = {
  plus: "+",
  stop: "■",
  send: "↑",
  chevron: "›",
  "chevron-down": "▾",
  check: "√",
  x: "×",
  key: "⊸",
  puzzle: "◇",
  copy: "⊡",
  code: "</>",
  image: "▣",
  alert: "!",
  sidebar: "◧",
  menu: "≡",
  log: "▤",
  refresh: "↻",
  external: "↗",
  file: "▯",
  folder: "▭",
  "folder-open": "▱",
  filter: "▽",
  search: "○",
  "folder-plus": "▭+",
  "pen-square": "+",
  gear: "⊛",
  "git-branch": "⋔",
  worktree: "⊞",
  laptop: "▬",
  star: "☆",
  more: "⋯",
  pin: "⊙",
  "pin-off": "⊘",
  question: "?",
  archive: "⊟",
  history: "◷",
  grid: "⊞",
  trash: "⊠",
  pencil: "/",
  brain: "※",
  chat: "▢",
  trajectory: "⋮",
  command: "»",
  terminal: ">_",
  hammer: "⊤",
  plug: "⏚",
  sliders: "≑",
  palette: "◐",
  "arrow-left": "←",
  redo: "↷",
  undo: "↶",
  link: "∞",
  skip: "⏭",
  maximize: "⤢",
  minimize: "⤡",
  spinner: "…",
  agent: "◉",
  bell: "◬",
};

/** The icon as a text glyph (★ for a filled star), hidden from assistive technology as the icons are: the control it marks carries the name. */
export const IconFallback = view<IconProps>("IconFallback", (h, props) =>
  h.span.attr("aria-hidden", "true").children(props.name === "star" && props.filled ? "★" : GLYPHS[props.name]),
);
