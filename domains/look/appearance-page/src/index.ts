import { load, save } from "@lemma/web/storage";
import {
  APPEARANCE_PLUGIN,
  LEGACY_KEYS,
  LOOK_PLUGINS,
  SCHEMES,
  decodeSettings,
  defaultTheme,
  legacySettings,
  resolveLook,
  settingValue,
  themeFor,
  themeTokens,
  Accents,
  Fonts,
  Themes,
  iconView,
} from "@lemma/look";
import type { Accent, AppearanceSettings, Field, Scheme } from "@lemma/look";
import { ActionIds, Actions } from "@lemma/actions";
import type { PaletteItem, PalettePage } from "@lemma/actions";
import { SectionIds, SettingsGroups, SettingsSections } from "@lemma/settings";
import { Notify, Slots, WebPlugins, defineWebPlugin, effect, lazyViews, memo, ownSignal, view } from "@lemma/web";
import type { SlotComponent, WebPluginsService } from "@lemma/web";
import { createOps } from "@lemma/web/ops";
import { onLookChange } from "@lemma/web/paint";
import styles from "./appearance-page.css?inline";
import { fontAvailable } from "./fonts.ts";
import type { Choices, Deps } from "./views.ts";

type PluginStatus = ReturnType<WebPluginsService["list"]>[number];

const isColor = (value: string) => CSS.supports("color", value);
/** Settings as one comparable value: what is set, by name. */
const same = (a: AppearanceSettings, b: AppearanceSettings) => {
  const set = (settings: AppearanceSettings) =>
    JSON.stringify(
      Object.entries(settings)
        .filter(([, value]) => value !== undefined)
        .sort(),
    );
  return set(a) === set(b);
};

/**
 * Settings › Appearance, and the palette's Theme page: an editor
 * of the `appearance` plugin's config, which it reads from the plugin list and
 * writes as the Plugins page would, without depending on that plugin, so it
 * stays put while the plugin restarts with each change. Its preview resolves
 * the look with the same model, from what the look's slots offer. On its first
 * start it carries the scheme and width an older app kept in the browser into
 * that config.
 */
export default defineWebPlugin({
  id: "look.appearance-page",
  styles,
  requires: { slots: Slots, webPlugins: WebPlugins, notify: Notify },
  setup: ({ slots, webPlugins, notify }, plugin) => {
    // The page's views load once settings first draw them, apart from the page's first script.
    const views = lazyViews(() => import("./views.ts"));
    const [AccentPicker, CornersSetting, FontSetting, PluginSwitch, Preview, SchemePicker, TextSizeSetting, ThemeCards, WidthSetting] = [
      views("AccentPicker"),
      views("CornersSetting"),
      views("FontSetting"),
      views("PluginSwitch"),
      views("Preview"),
      views("SchemePicker"),
      views("TextSizeSetting"),
      views("ThemeCards"),
      views("WidthSetting"),
    ] as const;
    const row = () => webPlugins.list().find((candidate) => candidate.id === APPEARANCE_PLUGIN);
    const saved = memo(() => decodeSettings(row()?.config?.values), { equals: same });
    // Writes to the plugin's config wait for the one before, which could otherwise land after them. The settings last
    // asked for show until their write ends, when the plugin list has them; an earlier write failing leaves them shown.
    const writes = createOps<"config", AppearanceSettings>();
    const settings = () => {
      const writing = writes.of("config");
      return writing?._tag === "Running" ? writing.value : saved();
    };
    /** Writes `values` to `appearance`'s config, showing `shown` until it is done; a failure is said as `what`. */
    const write = (appearance: PluginStatus, shown: AppearanceSettings, values: Readonly<Record<string, unknown>>, what: string) =>
      writes
        .run("config", shown, () => webPlugins.setConfig(appearance, values))
        .then(
          () => {},
          (error: unknown) => notify.report(error, what),
        );
    // Once: carry the scheme and width an older app kept in this browser into config, then forget them. A field
    // config sets already wins. `?safe` ignores the config, so it would look empty: the keys wait for a normal start.
    let carried = webPlugins.safe;
    effect(() => {
      const appearance = row();
      if (carried || appearance === undefined) return;
      carried = true;
      const legacy = legacySettings({ scheme: load(LEGACY_KEYS.scheme), contentWidth: load(LEGACY_KEYS.contentWidth) }, saved());
      const forget = () => {
        for (const key of Object.values(LEGACY_KEYS)) save(key, undefined);
      };
      if (Object.keys(legacy).length === 0) return forget();
      writes
        .run("config", { ...saved(), ...legacy }, () => webPlugins.setConfig(appearance, legacy))
        .then(forget, (error: unknown) => notify.report(error, "Could not carry over the appearance"));
    });
    const set = (field: Field, value: string | undefined) => {
      const next = settingValue(field, value);
      if (settings()[field] === next) return;
      const appearance = row();
      if (appearance === undefined) {
        notify.toast({ level: "error", message: "The appearance plugin is not installed" });
        return;
      }
      void write(appearance, { ...settings(), [field]: next }, { [field]: next ?? null }, "Could not change the appearance");
    };

    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const [prefersDark, setPrefersDark] = ownSignal(dark.matches);
    const onScheme = () => setPrefersDark(dark.matches);
    plugin.listen(dark, "change", onScheme);

    const choices = memo<Choices>(() => ({ themes: slots.list(Themes), accents: slots.list(Accents), fonts: slots.list(Fonts) }));
    const look = memo(() => resolveLook(settings(), choices(), prefersDark(), isColor));
    // Whether a font is installed can change while the page is open (a plugin declares one, a font loads): its labels ask
    // again then. Each family is measured once until then, so a font's label drawn again (each key typed in the custom
    // font field) measures nothing.
    const [fontsChanged, setFontsChanged] = ownSignal(0);
    const measured = new Map<string, boolean>();
    const recheck = () => {
      measured.clear();
      setFontsChanged((count) => count + 1);
    };
    plugin.onCleanup(onLookChange(recheck));
    plugin.listen(document.fonts, "loadingdone", recheck);
    const fontShows = (family: string) => {
      fontsChanged();
      let shows = measured.get(family);
      if (shows === undefined) measured.set(family, (shows = fontAvailable(family)));
      return shows;
    };
    const deps: Deps = { settings, set, choices, look, fontShows };

    // Which theme rows show: a scheme with a choice of themes, or a theme chosen that is gone. Memos, so a pick redraws no row.
    const choosing = (scheme: Scheme) =>
      memo(
        () =>
          choices().themes.filter((theme) => theme.scheme === scheme).length > 1 ||
          look().missing.some((choice) => choice.field === (scheme === "light" ? "lightTheme" : "darkTheme")),
      );
    /** The themes offered for `scheme`, for a search to find them by name. */
    const titles = (scheme: Scheme) =>
      choices()
        .themes.filter((theme) => theme.scheme === scheme)
        .map((theme) => theme.title)
        .join(" ");
    const choosingLight = choosing("light");
    const choosingDark = choosing("dark");

    // The rows, each made once: a group asked for its entries again (the Theme group, as the look changes) keeps its rows
    // drawn, and a menu open in one (`SettingsGroup.entries`).
    const previewRows = [{ text: "Preview look config", view: view("AppearancePreviewRow", (h) => Preview(h, { props: { deps } })) }];
    const schemeRow = { text: "Theme scheme color mode dark light system", view: view("AppearanceSchemeRow", (h) => SchemePicker(h, { props: { deps } })) };
    // A theme row is one object, its text read as a search asks, so a theme added or removed keeps the row drawn.
    const themeRow = (scheme: Scheme) => ({
      get text() {
        return `${scheme === "light" ? "Light" : "Dark"} theme palette ${titles(scheme)}`;
      },
      view: view(`AppearanceThemeRow:${scheme}`, (h) => ThemeCards(h, { props: { deps, scheme } })),
    });
    const lightRow = themeRow("light");
    const darkRow = themeRow("dark");
    const accentRow = {
      text: "Accent color colour highlight primary buttons links",
      view: view("AppearanceAccentRow", (h) => AccentPicker(h, { props: { deps } })),
    };
    const textRows = [
      {
        text: "Font typeface interface family",
        view: view("AppearanceFontRow", (h) =>
          FontSetting(h, { props: { deps, kind: "ui", title: "Interface", description: "Menus, settings, and the conversation." } }),
        ),
      },
      {
        text: "Monospace font code typeface mono",
        view: view("AppearanceMonoFontRow", (h) =>
          FontSetting(h, { props: { deps, kind: "mono", title: "Code", description: "Code blocks, diffs, and tool output." } }),
        ),
      },
      { text: "Text size font scale zoom larger smaller", view: view("AppearanceTextSizeRow", (h) => TextSizeSetting(h, { props: { deps } })) },
    ];
    const layoutRows = [
      { text: "Corners radius rounded square round", view: view("AppearanceCornersRow", (h) => CornersSetting(h, { props: { deps } })) },
      { text: "Conversation width layout wide full", view: view("AppearanceWidthRow", (h) => WidthSetting(h, { props: { deps } })) },
    ];
    const painting = () => row()?.state === "active";
    const customized = () => Object.values(settings()).some((value) => value !== undefined);
    const reset = () => {
      const appearance = row();
      if (appearance === undefined) return;
      const cleared = Object.fromEntries(Object.keys(settings()).map((field) => [field, null]));
      return write(appearance, {}, cleared, "Could not reset the appearance");
    };

    // The look's optional plugins, each a switch: on and off as the Plugins page turns them. A plugin's turns run one
    // after another, and the last one asked for shows until it is done, so a second click never flicks back between.
    const turning = createOps<string, boolean>();
    const pluginRow = (id: string) => webPlugins.list().find((candidate) => candidate.id === id);
    const isOn = (found: PluginStatus) => {
      const turn = turning.of(found.id);
      return turn?._tag === "Running" ? turn.value : found.enabled;
    };
    const turn = (found: PluginStatus, on: boolean) =>
      void turning
        .run(found.id, on, () => webPlugins.setEnabled(found, on))
        .catch((error: unknown) => notify.report(error, `Could not turn ${on ? "on" : "off"} ${found.id}`));
    const switches = [
      {
        id: LOOK_PLUGINS.highlight,
        title: "Syntax highlighting",
        text: "Syntax highlighting code colors shiki",
        description: "Colors code blocks by their language.",
      },
      {
        id: LOOK_PLUGINS.diagrams,
        title: "Diagrams",
        text: "Diagrams mermaid charts flowcharts",
        description: "Draws mermaid code blocks as diagrams, with their source a click away.",
      },
      {
        id: LOOK_PLUGINS.fileIcons,
        title: "File icons",
        text: "File icons type colored",
        description: "Shows each file's type as its own colored icon, wherever a file is named.",
      },
    ] as const;
    // Made once each, offered while their plugin is there.
    const switchRows = switches.map((entry) => ({
      id: entry.id,
      text: entry.text,
      view: view(`AppearancePluginRow:${entry.id}`, (h) => {
        const found = pluginRow(entry.id);
        return found === undefined
          ? null
          : PluginSwitch(h, { props: { title: entry.title, description: entry.description, on: isOn(found), onChange: (on) => turn(found, on) } });
      }),
    }));

    const resetNow = plugin.action("reset appearance", reset);
    const section = SectionIds.appearance;
    slots.add(SettingsSections, {
      id: section,
      order: 10,
      title: "Appearance",
      icon: iconView("palette"),
      intro: view("AppearanceIntro", (h) =>
        painting()
          ? null
          : h.p.class("callout").children("The appearance plugin is off, so the system scheme and Lemma's own look show. These settings apply when it is on."),
      ),
      // Always there, so the first change moves nothing on the page; it does something once a setting is not its default.
      // Marked disabled rather than disabled, so pressing it keeps its focus (and its tip says why it does nothing).
      actions: view("AppearanceReset", (h) =>
        h.button
          .class("button small")
          .attrs({
            "aria-disabled": customized() ? undefined : "true",
            "data-tip": customized() ? "Return every appearance setting to its default" : "Every appearance setting is its default",
          })
          .on("click", () => (customized() && resetNow(), undefined))
          .children("Reset"),
      ),
    });
    slots.add(SettingsGroups, {
      id: "appearance.preview",
      order: 0,
      section,
      entries: () => previewRows,
    });
    slots.add(SettingsGroups, {
      id: "appearance.theme",
      order: 10,
      section,
      title: "Theme",
      entries: () => [schemeRow, ...(choosingLight() ? [lightRow] : []), ...(choosingDark() ? [darkRow] : []), accentRow],
    });
    slots.add(SettingsGroups, {
      id: "appearance.text",
      order: 20,
      section,
      title: "Text",
      entries: () => textRows,
    });
    slots.add(SettingsGroups, {
      id: "appearance.layout",
      order: 30,
      section,
      title: "Layout",
      entries: () => layoutRows,
    });
    slots.add(SettingsGroups, {
      id: "appearance.plugins",
      order: 40,
      section,
      title: "Code and files",
      entries: () => switchRows.filter((row) => pluginRow(row.id) !== undefined),
    });

    // The palette's Theme page: the Theme group's choices, the scheme, each scheme's theme, and the accent, each theme and
    // accent shown in its own colors.
    // Each swatch is one component per look it shows, so the palette draws the same one each time it asks for its items.
    const swatches = new Map<string, SlotComponent>();
    const swatch = (key: string, make: () => SlotComponent) => {
      let found = swatches.get(key);
      if (found === undefined) swatches.set(key, (found = make()));
      return found;
    };
    const themeSwatch = (scheme: Scheme, theme: Parameters<typeof themeTokens>[0]) => {
      const tokens = themeTokens(theme);
      return swatch(`theme\u0000${scheme}\u0000${JSON.stringify(tokens)}`, () =>
        view("AppearanceThemeSwatch", (h) => h.span.class("appearance-swatch appearance-swatch-theme").attr("data-theme", scheme).style(tokens)),
      );
    };
    const accentSwatch = (color: string) =>
      swatch(`accent\u0000${color}`, () => view("AppearanceAccentSwatch", (h) => h.span.class("appearance-swatch").style({ background: color })));
    const colorOf = (accent: Accent) => (typeof accent.color === "string" ? accent.color : accent.color[look().scheme]);
    const themePage = (scheme: Scheme): PalettePage => {
      const field = scheme === "light" ? "lightTheme" : "darkTheme";
      return {
        title: scheme === "light" ? "Light theme" : "Dark theme",
        items: () => {
          const themes = choices().themes;
          const shown = themeFor(settings(), themes, scheme);
          const fallback = defaultTheme(themes, scheme);
          return themes
            .filter((theme) => theme.scheme === scheme)
            .map((theme) => ({
              key: `appearance.theme:${theme.id}`,
              title: theme.title,
              icon: themeSwatch(scheme, theme),
              current: shown?.id === theme.id,
              run: () => set(field, theme.id === fallback?.id ? undefined : theme.id),
            }));
        },
      };
    };
    const accentPage: PalettePage = {
      title: "Accent",
      items: () => [
        {
          key: "appearance.accent:theme",
          title: "The theme's own",
          icon: themeSwatch(look().scheme, themeFor(settings(), choices().themes, look().scheme)),
          current: settings().accent === undefined,
          run: () => set("accent", undefined),
        },
        ...choices().accents.map((accent) => ({
          key: `appearance.accent:${accent.id}`,
          title: accent.title,
          icon: accentSwatch(colorOf(accent)),
          current: settings().accent === accent.id,
          run: () => set("accent", accent.id),
        })),
      ],
    };
    const themeItems = (): PaletteItem[] => {
      const scheme = settings().scheme ?? "system";
      const shownTheme = (each: Scheme) => themeFor(settings(), choices().themes, each);
      const accent = settings().accent;
      const preset = choices().accents.find((each) => each.id === accent);
      return [
        // Light and dark show their theme; the system's, the computer it follows.
        ...SCHEMES.map((choice) => ({
          key: `appearance.scheme:${choice.value}`,
          category: "Scheme",
          title: choice.label,
          keywords: ["mode"],
          icon: choice.value === "system" ? iconView("laptop") : themeSwatch(choice.value, shownTheme(choice.value)),
          current: scheme === choice.value,
          run: () => set("scheme", choice.value),
        })),
        ...[...(choosingLight() ? (["light"] as const) : []), ...(choosingDark() ? (["dark"] as const) : [])].map((each: Scheme) => ({
          key: `appearance.${each}-theme`,
          title: each === "light" ? "Light theme" : "Dark theme",
          detail: shownTheme(each)?.title,
          icon: themeSwatch(each, shownTheme(each)),
          page: () => themePage(each),
        })),
        {
          key: "appearance.accent",
          title: "Accent",
          detail: accent === undefined ? "The theme's own" : (preset?.title ?? accent),
          icon: accent === undefined ? themeSwatch(look().scheme, shownTheme(look().scheme)) : accentSwatch(preset === undefined ? accent : colorOf(preset)),
          page: () => accentPage,
        },
      ];
    };
    slots.add(Actions, {
      id: "appearance.theme",
      order: 200,
      title: "Theme…",
      category: "Appearance",
      icon: iconView("palette"),
      keywords: ["scheme", "dark mode", "light mode", "accent", "color", "colour"],
      page: () => ({ title: "Theme", items: themeItems }),
      run: () => slots.get(Actions, ActionIds.palette)?.run("appearance.theme"),
    });
  },
});
