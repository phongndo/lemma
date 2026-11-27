import { SectionIds, SettingsGroups, configSetting } from "@lemma/settings";
import { SettingRow } from "@lemma/look";
import { get, latest, local, owned, ref, set, view } from "@lemma/web";
import type { NotifyService, PluginsService, SlotsService } from "@lemma/web";
import { ENGINES, SEARCH } from "./address.ts";

const CUSTOM = "\0custom";

interface SearchSettingProps {
  readonly value: string;
  readonly onChange: (url: string) => void;
}

/** Where the address bar sends a search: an engine by name, or an address of one's own. */
const SearchSetting = view<SearchSettingProps>("SearchSetting", (h, props, model) => {
  const now = latest(model, "props", props);
  const writing = local(model, "writing", false);
  /** Picking Custom… focuses its field once it is drawn. */
  const bag = owned(model, "bag", () => ({ focus: false }));
  const known = ENGINES.some((engine) => engine.url === props.value);
  const selected = get(writing) || !known ? CUSTOM : props.value;
  return SettingRow(h, {
    title: "Search engine",
    description: "Where the browser's address bar sends what is not an address.",
    children: h.div.class("browser-search-setting").children(
      h.select
        .class("field")
        .attr("aria-label", "Search engine")
        .prop("value", selected)
        .on("change", ({ value: next }) => {
          set(writing, next === CUSTOM);
          if (next === CUSTOM) bag.focus = true;
          else props.onChange(next);
          return undefined;
        })
        .children(
          ...ENGINES.map((engine) => h.option.key(engine.url).attr("value", engine.url).children(engine.title)),
          h.option.key(CUSTOM).attr("value", CUSTOM).children("Custom…"),
        ),
      selected === CUSTOM
        ? h.input
            .class("field")
            .attrs({ "aria-label": "Search address: %s is what was typed", spellcheck: "false", placeholder: "https://example.com/search?q=%s" })
            .onMount(
              ref<HTMLInputElement>((input) => {
                // Set once, as it is placed: what is typed then is the person's, until it is saved on blur.
                input.value = known ? "" : props.value;
                if (bag.focus) {
                  bag.focus = false;
                  input.focus();
                }
                const keydown = (event: KeyboardEvent) => {
                  if (event.key === "Enter") input.blur();
                };
                const blur = () => {
                  set(writing, false);
                  const url = input.value.trim();
                  if (url !== "") now().onChange(url);
                };
                input.addEventListener("keydown", keydown);
                input.addEventListener("blur", blur);
                return () => {
                  input.removeEventListener("keydown", keydown);
                  input.removeEventListener("blur", blur);
                };
              }),
            )
        : null,
    ),
  });
});

/** Its search engine, in General: its own config, written as the Plugins page would. */
export const addSettings = (slots: SlotsService, webPlugins: PluginsService, notify: NotifyService, id: string, config: () => string) => {
  const search = configSetting<string>(webPlugins, notify, id, "search");
  // Made once: the group's entries are read again as what they read changes, and a row made anew would draw again.
  const row = view("BrowserSearchSetting", (h) => SearchSetting(h, { props: { value: search.value() ?? config() ?? SEARCH, onChange: search.set } }));
  const entries = [{ text: `Browser search engine address bar web ${ENGINES.map((engine) => engine.title).join(" ")}`, view: row }];
  slots.add(SettingsGroups, {
    id: "browser.settings",
    order: 60,
    section: SectionIds.general,
    title: "Browser",
    entries: () => entries,
  });
};
