import { fieldText, get, latest, local, peek, ref, set, textValue, view } from "@lemma/web";
import type { Accessor, SlotItem } from "@lemma/web";
import { fontAvailable } from "./fonts.ts";
import { tokenColor } from "@lemma/web/paint";
import { radioGroupKey } from "@lemma/web/keys";
import {
  CORNERS,
  SCHEMES,
  TEXT_SIZES,
  WIDTHS,
  defaultTheme,
  themeFor,
  themeTokens,
  CheckIcon,
  Markdown,
  Segmented,
  SendIcon,
  SettingRow,
  Toggle,
} from "@lemma/look";
import type { AppearanceSettings, Field, Look, Scheme, Accent, Font, Theme } from "@lemma/look";

/** What the plugins offer, by slot, in order. */
export interface Choices {
  readonly themes: readonly SlotItem<Theme>[];
  readonly accents: readonly SlotItem<Accent>[];
  readonly fonts: readonly SlotItem<Font>[];
}

export interface Deps {
  /** The `appearance` plugin's config, with what was just set. */
  readonly settings: Accessor<AppearanceSettings>;
  /** Writes one field; a default or blank value unsets it. */
  readonly set: (field: Field, value: string | undefined) => void;
  readonly choices: Accessor<Choices>;
  /** The look the settings choose, as the `appearance` plugin paints it. */
  readonly look: Accessor<Look>;
  /** Counts the times the fonts may have changed (a plugin declares one, a font loads): a font's label reads it to ask again then. */
  readonly fontsChanged: Accessor<number>;
}

const SAMPLE = [
  "There are three packages: [client](https://lemma.invalid/client), [contracts](https://lemma.invalid/contracts), and [core](https://lemma.invalid/core).",
  "",
  "```ts",
  'import { boot } from "./ui/boot.tsx"; // the entry point',
  "```",
].join("\n");

/**
 * A radio group's keys, as the kit's segmented control has them: the group is one Tab stop (its checked option), and
 * the arrows, Home, and End move the focus along its options, `pick`ing the one moved to. A native listener on the
 * group, attached in its `ref`, as the keys prevent the page's scroll.
 */
const radioKeys = (pick: (index: number) => void) =>
  ref<HTMLElement>((group) => {
    const keydown = (event: KeyboardEvent) => {
      const next = radioGroupKey(event as KeyboardEvent & { readonly currentTarget: Element });
      if (next !== undefined) pick(next);
    };
    group.addEventListener("keydown", keydown);
    return () => group.removeEventListener("keydown", keydown);
  });

const missingNote = (deps: Deps, field: Field, fallback: string) => {
  const missing = deps.look().missing.find((choice) => choice.field === field);
  return missing === undefined ? undefined : `"${missing.value}" is not offered by a plugin that is on, so ${fallback} shows.`;
};

/** The look as the chat draws it, with the parts it draws with, and the config it is. */
export const Preview = view<{ readonly deps: Deps }>("AppearancePreview", (h, props) => {
  const config = JSON.stringify(Object.fromEntries(Object.entries(props.deps.settings()).filter(([, value]) => value !== undefined)));
  return h.div.class("tw:grid tw:gap-2 tw:pt-1 tw:pb-3").children(
    h.div
      .attr("inert", "")
      .class("tw:grid tw:gap-3 tw:rounded tw:border tw:border-border tw:bg-bg-sunk tw:px-4 tw:py-3.5")
      .children(
        h.div.class("tw:justify-self-end tw:rounded tw:border tw:border-border tw:bg-bg-raised tw:px-3 tw:py-1").children("Show me the packages"),
        Markdown(h, { text: SAMPLE }),
        h.div
          .class("tw:flex tw:items-center tw:justify-between tw:rounded tw:border tw:border-border tw:bg-bg-raised tw:py-1.5 tw:pr-1.5 tw:pl-3 tw:text-text-3")
          .children("Reply…", h.span.class("tw:grid tw:size-7 tw:place-items-center tw:rounded-full tw:bg-accent tw:text-accent-fg").children(SendIcon(h))),
      ),
    h.p
      .class("tw:m-0 tw:font-mono tw:text-xs tw:text-text-3")
      .children("In config.jsonc's plugins: ", h.span.class("tw:text-text-2").children(`"look.appearance": { "config": ${config} }`)),
  );
});

/** System, light, or dark. */
export const SchemePicker = view<{ readonly deps: Deps }>("SchemePicker", (h, props) =>
  SettingRow(h, {
    title: "Scheme",
    description: "System follows your computer's light or dark setting as it changes.",
    children: Segmented(h, {
      label: "Scheme",
      value: props.deps.settings().scheme ?? "system",
      options: SCHEMES,
      onChange: (next) => props.deps.set("scheme", next),
    }),
  }),
);

/**
 * The themes offered for `scheme`, as cards that show each in its own colors: its background and text, a line of code,
 * and its accent. The one showing is marked in the app's accent.
 */
export const ThemeCards = view<{ readonly deps: Deps; readonly scheme: Scheme }>("ThemeCards", (h, props, model) => {
  const now = latest(model, "props", props);
  const field = props.scheme === "light" ? "lightTheme" : "darkTheme";
  const offeredOf = (current: typeof props) => current.deps.choices().themes.filter((theme) => theme.scheme === current.scheme);
  const offered = offeredOf(props);
  const shown = themeFor(props.deps.settings(), props.deps.choices().themes, props.scheme);
  const fallback = defaultTheme(props.deps.choices().themes, props.scheme);
  const title = props.scheme === "light" ? "Light theme" : "Dark theme";
  const pick = (current: typeof props, theme: SlotItem<Theme>) =>
    current.deps.set(field, theme.id === defaultTheme(current.deps.choices().themes, current.scheme)?.id ? undefined : theme.id);
  /** The group's Tab stop: the theme showing, or the first while none of these is. */
  const checked = Math.max(
    0,
    offered.findIndex((theme) => theme.id === shown?.id),
  );
  const description =
    missingNote(props.deps, field, fallback?.title ?? "the stylesheet's own") ??
    (props.scheme === "light"
      ? "Shown in the light scheme, and by day when following the system."
      : "Shown in the dark scheme, and by night when following the system.");
  return h.div.class("theme-setting").children(
    h.div.class("setting-text").children(h.div.class("setting-title").children(title), h.div.class("setting-desc").children(description)),
    // By place, not by object: a theme plugin starting again offers its themes anew, and the focused card stays.
    h.div
      .attrs({ role: "radiogroup", "aria-label": title, class: "theme-cards" })
      .onMount(
        radioKeys((index) => {
          const current = now();
          const theme = offeredOf(current)[index];
          if (theme !== undefined) pick(current, theme);
        }),
      )
      .children(
        offered.map((theme, index) =>
          h.button
            .key(String(index))
            .attrs({
              type: "button",
              role: "radio",
              class: "theme-card",
              "aria-checked": String(shown?.id === theme.id),
              "aria-label": theme.title,
              tabindex: index === checked ? "0" : "-1",
            })
            .on("click", () => (pick(props, theme), undefined))
            .children(
              h.span
                .class("theme-card-sample")
                .attrs({ "data-theme": props.scheme, "aria-hidden": "true" })
                .style(themeTokens(theme))
                .children(
                  h.span.class("theme-card-top").children(h.span.class("theme-card-type").children("Aa"), h.span.class("theme-card-accent")),
                  h.span
                    .class("theme-card-code")
                    .children(h.span.class("theme-card-keyword").children("let"), " x = ", h.span.class("theme-card-string").children('"lemma"')),
                ),
              h.span.class("theme-card-name").children(theme.title, shown?.id === theme.id ? CheckIcon(h) : null),
            ),
        ),
      ),
  );
});

/** A plugin of the look's, on or off: what it draws, and its switch. Gone while no plugin has its id. */
export const PluginSwitch = view<{ readonly title: string; readonly description: string; readonly on: boolean; readonly onChange: (on: boolean) => void }>(
  "PluginSwitch",
  (h, props) =>
    SettingRow(h, {
      title: props.title,
      description: props.description,
      children: Toggle(h, { label: props.title, checked: props.on, onChange: props.onChange }),
    }),
);

/** An accent's swatch: ringed in muted text while checked, and in the focus ring's color while focused. */
const DOT =
  "tw:size-6 tw:shrink-0 tw:rounded-full tw:border-0 tw:p-0 tw:shadow-[inset_0_0_0_1px_var(--border-strong)] tw:outline-2 tw:outline-offset-2 tw:outline-transparent tw:aria-checked:outline-text-3 tw:focus-visible:outline-(--focus-ring)";
const WHEEL = "var(--color-wheel)";

/** The theme's own accent, the accents plugins offer, and any other color. */
export const AccentPicker = view<{ readonly deps: Deps }>("AccentPicker", (h, props, model) => {
  const now = latest(model, "props", props);
  const picker = peek(local<{ element?: HTMLInputElement }>(model, "picker", () => ({})));
  const value = props.deps.settings().accent;
  const scheme = props.deps.look().scheme;
  const accents = props.deps.choices().accents;
  const custom = value !== undefined && !accents.some((accent) => accent.id === value);
  const colorOf = (accent: Accent) => (typeof accent.color === "string" ? accent.color : accent.color[scheme]);
  const own = themeTokens(themeFor(props.deps.settings(), props.deps.choices().themes, scheme));
  /** The checked option: the theme's own (0), an offered accent, or another color (last). */
  const checked = value === undefined ? 0 : custom ? accents.length + 1 : accents.findIndex((accent) => accent.id === value) + 1;
  /** The option with focus, while one has it. Moving to another color only focuses it, so the focused option, not the checked one, is the group's one Tab stop. */
  const focused = local<number | undefined>(model, "focused", undefined);
  const stop = (index: number) => ((get(focused) ?? checked) === index ? "0" : "-1");
  // Moving to another color only focuses it: picking one opens the color picker, which Enter or Space does.
  const pick = (index: number) => {
    const { deps } = now();
    const offered = deps.choices().accents;
    if (index === 0) deps.set("accent", undefined);
    else if (index <= offered.length) deps.set("accent", offered[index - 1]!.id);
  };
  return SettingRow(h, {
    title: "Accent",
    description: missingNote(props.deps, "accent", "the theme's accent") ?? "Buttons, links, and selection.",
    children: h.div
      .attrs({ role: "radiogroup", "aria-label": "Accent", class: "tw:flex tw:items-center tw:gap-2.5" })
      .onMount(
        ref<HTMLDivElement>((group) => {
          // Native listeners: the keys prevent the page's scroll, and focus moving reads its target and where it went.
          const keydown = (event: KeyboardEvent) => {
            const next = radioGroupKey(event as KeyboardEvent & { readonly currentTarget: Element });
            if (next !== undefined) pick(next);
          };
          const focusin = (event: FocusEvent) => {
            const index = [...group.querySelectorAll("[role=radio]")].indexOf(event.target as Element);
            if (index >= 0) set(focused, index);
          };
          const focusout = (event: FocusEvent) => {
            if (!group.contains(event.relatedTarget as Node | null)) set(focused, undefined);
          };
          group.addEventListener("keydown", keydown);
          group.addEventListener("focusin", focusin);
          group.addEventListener("focusout", focusout);
          return () => {
            group.removeEventListener("keydown", keydown);
            group.removeEventListener("focusin", focusin);
            group.removeEventListener("focusout", focusout);
          };
        }),
      )
      .children(
        h.button
          .key("own")
          .attrs({
            role: "radio",
            "aria-checked": String(value === undefined),
            tabindex: stop(0),
            "aria-label": "The theme's own",
            "data-tip": "The theme's own",
            "data-theme": scheme,
            class: `${DOT} tw:bg-accent`,
          })
          .style(own)
          .on("click", () => (props.deps.set("accent", undefined), undefined)),
        accents.map((accent, index) =>
          h.button
            .key(`accent-${index}`)
            .attrs({
              role: "radio",
              "aria-checked": String(value === accent.id),
              tabindex: stop(index + 1),
              "aria-label": accent.title,
              "data-tip": accent.title,
              class: DOT,
            })
            .style({ background: colorOf(accent) })
            .on("click", () => (props.deps.set("accent", accent.id), undefined)),
        ),
        h.button
          .key("other")
          .attrs({
            role: "radio",
            "aria-checked": String(custom),
            tabindex: stop(accents.length + 1),
            "aria-label": "Another color",
            "data-tip": custom ? value : "Another color",
            class: DOT,
          })
          .style({ background: custom ? value : WHEEL })
          .on("click", () => {
            const element = picker.element;
            if (element === undefined) return undefined;
            // The native picker takes a hex color: the accent showing, as one (a preset's is oklch, say).
            element.value = tokenColor("--accent");
            try {
              element.showPicker();
            } catch {
              element.click();
            }
            return undefined;
          }),
        h.input
          .key("picker")
          .attrs({ type: "color", tabindex: "-1", "aria-hidden": "true", class: "tw:sr-only" })
          .on("change", ({ value: color }) => (props.deps.set("accent", color), undefined))
          .onMount(
            ref<HTMLInputElement>((element) => {
              picker.element = element;
              return () => {
                if (picker.element === element) delete picker.element;
              };
            }),
          ),
      ),
  });
});

const CUSTOM = "\0custom";

/** A font offered by name (marked when it is not installed), the system's, or a font-family list of one's own. */
export const FontSetting = view<{ readonly deps: Deps; readonly kind: "ui" | "mono"; readonly title: string; readonly description: string }>(
  "FontSetting",
  (h, props, model) => {
    const field = props.kind === "ui" ? "font" : "monoFont";
    const fonts = props.deps.choices().fonts.filter((font) => font.kind === props.kind);
    const value = props.deps.settings()[field];
    const writing = local(model, "writing", false);
    /** What is being typed in the custom field, over the value it was typed over: it shows until the field is left or that value changes. */
    const draft = local<{ readonly text: string; readonly base: string } | undefined>(model, "draft", undefined);
    const input = peek(local<{ element?: HTMLInputElement; focus?: boolean }>(model, "input", () => ({})));
    const now = latest(model, "props", props);
    // Whether a font is installed can change while the page is open (a plugin declares one, a font loads): ask again then.
    props.deps.fontsChanged();
    const label = (font: Font) => (fontAvailable(font.family) ? font.title : `${font.title} (not installed)`);
    const selected = value === undefined ? (get(writing) ? CUSTOM : "") : fonts.some((font) => font.id === value) ? value : CUSTOM;
    const base = selected === CUSTOM ? (value ?? "") : "";
    const typed = get(draft);
    return SettingRow(h, {
      title: props.title,
      description: props.description,
      children: h.div.class("tw:grid tw:w-50 tw:gap-1.5").children(
        h.select
          .attrs({ class: "field", "aria-label": props.title })
          .on("change", ({ value: next }) => {
            set(draft, undefined);
            set(writing, next === CUSTOM);
            if (next === CUSTOM) {
              input.focus = true;
              input.element?.focus();
            } else props.deps.set(field, next);
            return undefined;
          })
          .children(
            h.option
              .key("")
              .attr("value", "")
              .selected(selected === "")
              .children(props.kind === "ui" ? "System" : "System monospace"),
            fonts.map((font) =>
              h.option
                .key(font.id)
                .attr("value", font.id)
                .selected(selected === font.id)
                .children(label(font)),
            ),
            h.option
              .key(CUSTOM)
              .attr("value", CUSTOM)
              .selected(selected === CUSTOM)
              .children("Custom…"),
          ),
        selected === CUSTOM
          ? h.input
              .attrs({
                class: "field",
                "aria-label": `${props.title}: a CSS font-family list`,
                spellcheck: "false",
                placeholder: props.kind === "ui" ? "Inter, sans-serif" : "Iosevka, monospace",
              })
              .prop(textValue, fieldText(typed !== undefined && typed.base === base ? typed.text : base))
              .on("input", ({ value: text }) => (set(draft, { text, base }), undefined))
              .onMount(
                ref<HTMLInputElement>((element) => {
                  input.element = element;
                  // Chosen from the select: the field takes the focus as it appears.
                  if (input.focus === true) {
                    input.focus = false;
                    element.focus();
                  }
                  const keydown = (event: KeyboardEvent) => {
                    if (event.key === "Enter") element.blur();
                  };
                  const blur = () => {
                    set(writing, false);
                    set(draft, undefined);
                    const current = now();
                    current.deps.set(current.kind === "ui" ? "font" : "monoFont", element.value);
                  };
                  element.addEventListener("keydown", keydown);
                  element.addEventListener("blur", blur);
                  return () => {
                    element.removeEventListener("keydown", keydown);
                    element.removeEventListener("blur", blur);
                    if (input.element === element) delete input.element;
                  };
                }),
              )
          : null,
      ),
    });
  },
);

/** How wide the conversation runs. */
export const WidthSetting = view<{ readonly deps: Deps }>("WidthSetting", (h, props) =>
  SettingRow(h, {
    title: "Conversation width",
    description: "How wide the transcript and composer run on large screens.",
    children: Segmented(h, {
      label: "Conversation width",
      value: props.deps.settings().contentWidth ?? "default",
      options: WIDTHS,
      onChange: (next) => props.deps.set("contentWidth", next),
    }),
  }),
);

/** Every font, in every plugin, a step smaller or larger. */
export const TextSizeSetting = view<{ readonly deps: Deps }>("TextSizeSetting", (h, props) =>
  SettingRow(h, {
    title: "Text size",
    description: "Every font in the app, scaled together.",
    children: Segmented(h, {
      label: "Text size",
      value: props.deps.settings().textSize ?? "default",
      options: TEXT_SIZES,
      onChange: (next) => props.deps.set("textSize", next),
    }),
  }),
);

/** Every rounded corner, in every plugin, squarer or rounder. */
export const CornersSetting = view<{ readonly deps: Deps }>("CornersSetting", (h, props) =>
  SettingRow(h, {
    title: "Corners",
    description: "Every rounded corner in the app, scaled together.",
    children: Segmented(h, {
      label: "Corners",
      value: props.deps.settings().corners ?? "default",
      options: CORNERS,
      onChange: (next) => props.deps.set("corners", next),
    }),
  }),
);
