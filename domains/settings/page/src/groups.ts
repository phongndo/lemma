import { Contained } from "@lemma/web";
import type { Accessor, LiveH, SlotItem } from "@lemma/web";
import { SettingsGroups, SettingsSections } from "@lemma/settings";
import type { SettingsEntry, SettingsGroup, SettingsSection } from "@lemma/settings";
import type { EntryGroup } from "./settings.ts";

export type Section = SlotItem<SettingsSection>;
export type Group = SlotItem<SettingsGroup>;

/** An entry with the group that gave it, whose plugin draws its row. */
export type Entry = SettingsEntry & { readonly group: Group };

/** A group and its entries, asked in a memo of its own: what one group reads changing asks no other group again. */
export type Asked = {
  readonly group: Group;
  readonly entries: Accessor<readonly SettingsEntry[]>;
};

/** A section's groups from every plugin, in order; groups with the same title merge. */
export const groupsOf = (asked: readonly Asked[], section: string): EntryGroup<Entry>[] => {
  const merged: { title?: string; entries: Entry[] }[] = [];
  for (const { group, entries } of asked) {
    if (group.section !== section) continue;
    const given = entries().map((entry): Entry => ({
      text: entry.text,
      view: entry.view,
      group,
    }));
    const same = merged.find((candidate) => candidate.title === group.title);
    if (same === undefined)
      merged.push({
        ...(group.title === undefined ? {} : { title: group.title }),
        entries: given,
      });
    else same.entries.push(...given);
  }
  return merged.filter((group) => group.entries.length > 0);
};

/**
 * Groups by title (merged, each title is one group's, untitled ones too) and rows by entry: an entry given again keeps
 * its row, drawn contained as the plugin's that added its group.
 */
export const Groups = (h: LiveH, groups: readonly EntryGroup<Entry>[]) =>
  groups.map((group) =>
    h.section
      .key(group.title ?? "\u0000")
      .class("settings-group")
      .children(
        group.title ? h.h2.class("settings-group-title").children(group.title) : null,
        h.div.class("settings-rows").children(
          group.entries.map((entry) =>
            Contained(h, {
              slot: SettingsGroups,
              item: entry.group,
              component: entry.view,
            }),
          ),
        ),
      ),
  );

/**
 * A section's head, every section's alike, under the breadcrumb that names it: what the section is for, and its own
 * buttons at the end. A section with neither has none.
 */
export const SectionHead = (h: LiveH, section: Section) =>
  section.description === undefined && section.actions === undefined
    ? null
    : h.header.class("settings-section-head").children(
        section.description ? h.p.class("settings-section-description").children(section.description) : null,
        section.actions === undefined
          ? null
          : h.div.class("settings-section-actions").children(
              Contained(h, {
                slot: SettingsSections,
                item: section,
                component: section.actions,
              }),
            ),
      );
