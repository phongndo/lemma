/**
 * The shared parts' bundled implementations, which the web app hands web halves as `api.defaults`, to wrap or fall back
 * to. Each is a component (`SlotComponent`), and `icons` is each icon by name as one. The popover and the SVG drop use
 * the running `look.kit`'s handle while it runs, and listen themselves while it is off (`pageHandle`).
 */
import { makePopover } from "./components/popover.ts";
import { makeSvgDrop } from "./components/picture.ts";
import { pageHandle } from "./components/handle.ts";

export { ConfigForm } from "./components/config-form.ts";
export { CopyButton } from "./components/copy-button.ts";
export { Dialog } from "./components/dialog.ts";
export { PlainFileIcon } from "./components/file-icon.ts";
export { DefaultIcon, icons } from "./components/icons.ts";
export { Markdown } from "./components/markdown.ts";
export { ProviderLogo } from "./components/provider-logo.ts";
export { Segmented, SettingRow } from "./components/setting-row.ts";
export { SearchField } from "./components/search-field.ts";
export { SearchList } from "./components/search-list.ts";
export { Toggle } from "./components/toggle.ts";
export { Picture } from "./components/picture.ts";
export { ConfirmDelete, MenuItem } from "./components/menu.ts";

export const Popover = makePopover(pageHandle);
export const SvgDrop = makeSvgDrop(pageHandle);
