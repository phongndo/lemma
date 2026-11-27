import type { PluginStatus } from "@lemma/contracts";
import { defineRoute } from "@lemma/router";
import { defineSlot } from "@lemma/web";
import type { Accessor, SlotComponent } from "@lemma/web";
import { Context, Schema } from "effect";

export interface SettingsService {
  /** The open section's id; undefined while settings are not the page shown. */
  readonly section: Accessor<string | undefined>;
  /**
   * Goes to a section, with `params` for it (the Plugins page's `plugin`, say);
   * without them, a section opens as it was last left. Undefined closes
   * settings, returning to where they were opened from.
   */
  readonly open: (section: string | undefined, params?: Readonly<Record<string, string>>) => void;
  /** The open section's own state in the address (`?plugin=agent&tab=faults`): strings by name. */
  readonly params: Accessor<Readonly<Record<string, string>>>;
  /** Changes some of them in place (no new history entry); undefined removes one. */
  readonly setParams: (patch: Readonly<Record<string, string | undefined>>) => void;
}

export class Settings extends Context.Service<Settings, SettingsService>()("lemma-web/Settings") {}

/** A settings section (General when absent); its search is the section's own state, as strings. */
export const SettingsRoute = defineRoute("settings", {
  path: "/settings/:section?",
  search: Schema.Record(Schema.String, Schema.String),
});

/**
 * A section of the settings. Every section opens on one head, which the settings page draws while it is browsed (not
 * in search results): its title is in the page's breadcrumb, then a line with its `description` and its `actions`.
 * Its rows, whether its groups' or a `body`'s own, sit on one grid: the foundation's `.setting-row`, with a
 * `.setting-lead` (a picture, an icon, a checkbox) before its `.setting-text`, starting at the column's edge; a row
 * picked or opened under the pointer adds `.setting-row-pick`, whose fill reaches past that edge.
 */
export interface SettingsSection {
  readonly title: string;
  readonly icon: SlotComponent;
  /** What the section is for, in a line at the start of its head. */
  readonly description?: string;
  /** Shown under its head, above its groups, while browsing it. */
  readonly intro?: SlotComponent;
  /** The section's own buttons (New profile, Add an integration), at the end of its head. */
  readonly actions?: SlotComponent;
  /** Shown while browsing a section with no entries. */
  readonly empty?: SlotComponent;
  /** Something needing attention, shown in the nav and on the sidebar's settings button. */
  readonly badge?: Accessor<string | undefined>;
  /**
   * What the badge is: `error` (the default), trouble to fix, which the settings button counts and its menu offers a
   * row for; or `info`, news (an update out), drawn neutrally, and only a dot on the button.
   */
  readonly badgeTone?: "error" | "info";
  /** Shown instead of the section's groups while browsing it, full width; its groups then only answer searches. */
  readonly body?: SlotComponent;
}

export const SettingsSections = defineSlot<SettingsSection>("settings.sections");

/**
 * What the settings button at the sidebar's foot offers beside settings: the profiles to switch to, a check for
 * updates. While no item shows, the button opens settings; while one does, it opens a menu of their rows, each
 * item's between separators, in order, with Settings last.
 */
export interface SettingsMenuItem {
  /** Shown while this returns true; always when absent. Reactive. */
  readonly when?: Accessor<boolean>;
  /**
   * What the button shows instead of the gear while this item shows, and what it calls itself before "Settings" (a
   * profile's avatar, and its name). The first item showing that has one gives it.
   */
  readonly face?: { readonly icon: SlotComponent; readonly label: Accessor<string> };
  /** Its rows of the menu: `menu-item`s (role `menuitem` or `menuitemradio`), which call `close` when picked. */
  readonly component: SlotComponent<{ readonly close: () => void }>;
}

export const SettingsMenu = defineSlot<SettingsMenuItem>("settings.menu");

export interface SettingsEntry {
  /** Everything a search should match. */
  readonly text: string;
  /** Its row: drawn contained, as the plugin's that added the group. */
  readonly view: SlotComponent;
}

/** Entries in a section; groups with the same title merge, in order. */
export interface SettingsGroup {
  readonly section: string;
  readonly title?: string;
  /**
   * Asked again when what it reads changes, and only then. An entry given again (the same object) keeps its row, and
   * whatever is open in it, such as a menu; one made anew draws its row again. So a group that reads state to choose
   * its rows makes each row once, and a row drawn from a snapshot of data is made with it.
   */
  readonly entries: Accessor<readonly SettingsEntry[]>;
}

export const SettingsGroups = defineSlot<SettingsGroup>("settings.groups");

/** A tab in the Plugins page's inspector, for the plugin selected there: Overview, Wiring, Settings, and Faults are its defaults. */
export interface PluginTab {
  /** Its label for this plugin, with a count, say; undefined leaves the tab out. */
  readonly label: (plugin: PluginStatus, kind: "host" | "web") => string | undefined;
  readonly component: SlotComponent<{ readonly plugin: PluginStatus; readonly kind: "host" | "web" }>;
}

export const PluginTabs = defineSlot<PluginTab>("plugins.tabs");

/**
 * A line of the Plugins page's summary, beside the host's facts: something
 * worth knowing before a switch or a reload restarts plugins, such as the
 * turns running. It leaves with the plugin that adds it.
 */
export interface PluginsFact {
  readonly label: string;
  /** What it says now; undefined leaves the line out. Reactive. */
  readonly value: () => string | undefined;
  /** Its tooltip. */
  readonly tip?: string;
}

export const PluginsFacts = defineSlot<PluginsFact>("plugins.facts");

/**
 * Settings sections other plugins add groups to or link to: `general` comes
 * with Settings (a replacement provides it), `keyboard` with the shortcuts page,
 * and `plugins` with the Plugins page.
 */
export const SectionIds = { general: "general", appearance: "appearance", keyboard: "keyboard", plugins: "plugins" } as const;
export * from "./config.ts";
export { SETTINGS_CONTRACT } from "./version.ts";
