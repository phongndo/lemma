import { IdenticonAvatar } from "./components/avatar.ts";
import { ConfigForm } from "./components/config-form.ts";
import { CopyButton } from "./components/copy-button.ts";
import { Dialog } from "./components/dialog.ts";
import { PlainFileIcon } from "./components/file-icon.ts";
import { DefaultIcon } from "./components/icons.ts";
import { Markdown } from "./components/markdown.ts";
import { ConfirmDelete, MenuItem } from "./components/menu.ts";
import { Picture, makeSvgDrop } from "./components/picture.ts";
import { makePopover } from "./components/popover.ts";
import { ProviderLogo } from "./components/provider-logo.ts";
import { Segmented, SettingRow } from "./components/setting-row.ts";
import { SearchField } from "./components/search-field.ts";
import { SearchList } from "./components/search-list.ts";
import { Toggle } from "./components/toggle.ts";
import { ProviderLogoPart } from "@lemma/llm/web";
import {
  AvatarPart,
  ConfigFormPart,
  ConfirmDeletePart,
  CopyButtonPart,
  DialogPart,
  FileIconPart,
  IconPart,
  MarkdownPart,
  MenuItemPart,
  PicturePart,
  PopoverPart,
  SearchFieldPart,
  SearchListPart,
  SegmentedPart,
  SettingRowPart,
  SvgDropPart,
  TogglePart,
} from "@lemma/look";
import { Slots, defineWebPlugin } from "@lemma/web";
import type { Part, SlotComponent } from "@lemma/web";
import styles from "./kit.css?inline";

/**
 * The shared parts every view draws with: markdown, dialogs, menus, search lists, toggles,
 * copy buttons, setting rows, the config form, provider logos, icons, file icons, and agents' avatars. The only plugin
 * that imports rendering components; everything else draws these parts, so
 * replacing one here (or adding one of its own from any plugin, as its items
 * are in the phase `default`) changes it everywhere.
 */
export default defineWebPlugin({
  id: "look.kit",
  styles,
  requires: { slots: Slots },
  setup: ({ slots }, plugin) => {
    const add = <P extends Record<string, any>>(part: Part<P>, component: SlotComponent<P>) =>
      slots.add(part, { id: `kit.${part.name.slice("part.".length)}`, phase: "default", component });
    add(MarkdownPart, Markdown);
    add(DialogPart, Dialog);
    // The popover and the SVG drop are made with this plugin's handle: what they listen to and run is its.
    add(PopoverPart, makePopover(plugin));
    add(TogglePart, Toggle);
    add(SearchFieldPart, SearchField);
    add(SearchListPart, SearchList);
    add(CopyButtonPart, CopyButton);
    add(SettingRowPart, SettingRow);
    add(SegmentedPart, Segmented);
    add(ConfigFormPart, ConfigForm);
    add(ProviderLogoPart, ProviderLogo);
    add(PicturePart, Picture);
    add(SvgDropPart, makeSvgDrop(plugin));
    add(MenuItemPart, MenuItem);
    add(ConfirmDeletePart, ConfirmDelete);
    add(IconPart, DefaultIcon);
    add(FileIconPart, PlainFileIcon);
    add(AvatarPart, IdenticonAvatar);
  },
});
