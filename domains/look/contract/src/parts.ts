import type { ConfigField, ConfigValues } from "@lemma/contracts";
import { definePart, partView, view } from "@lemma/web";
import type { Content, LiveH, SlotComponent } from "@lemma/web";
import { ConfigFormFallback, IconFallback, PopoverFallback, SearchFieldFallback, SegmentedFallback, ToggleFallback } from "./fallbacks.ts";

/*
 * Parts: the pieces plugins draw with, and the pieces of the big views. Each
 * is a region slot (see `definePart`): wherever a plugin uses one, the first
 * item renders, and a default is added in the phase `default`, so any plugin, a
 * user's web half too, replaces a part everywhere by adding an item of its own.
 * `look.kit` supplies the shared parts; a view supplies its own.
 * Plugins draw these through their views below (`partView`), never by
 * importing a component. The parts the always-on plugins draw (`frame.shell`,
 * `frame.pages`, `settings.page`, and `settings.plugins`) declare a plain
 * fallback (`fallbacks.ts`), which renders while nothing provides them, so
 * with `look.kit` off the Plugins page still searches, switches plugins, and
 * edits their settings.
 */

export interface MarkdownProps {
  readonly text: string;
  readonly class?: string;
  /** Still arriving: a code block whose fence has not closed is incomplete. */
  readonly streaming?: boolean;
}

/** Model text as sanitized markdown; fenced code renders through `CodeBlocks`. */
export const MarkdownPart = definePart<MarkdownProps>("markdown");

export interface DialogProps {
  readonly title?: Content;
  readonly label?: string;
  readonly onClose?: (() => void) | undefined;
  readonly children: Content;
  readonly footer?: Content;
  readonly class?: string;
  readonly labelledBy?: string;
  /** False keeps it open when the backdrop is clicked: closing would lose work a stray click should not (a login under way). */
  readonly closeOnBackdrop?: boolean;
}

/**
 * A modal: backdrop, Escape to close, focus kept inside. While it shows it holds back the page's keys (`holdModal` in
 * `@lemma/frame`), so a dialog drawn with it does whether or not `Dialogs` opened it: a replacement holds them too.
 */
export const DialogPart = definePart<DialogProps>("dialog");

/** Which side of its trigger a menu opens on (it flips when the other has more room), and how it lines up: with the trigger's start or end edge, or centered on it (`top`, `bottom`). */
export type Placement = "top" | "bottom" | "top-start" | "top-end" | "bottom-start" | "bottom-end";

export interface PopoverProps {
  readonly label: string;
  readonly trigger: Content;
  readonly triggerClass?: string;
  readonly placement?: Placement;
  readonly disabled?: boolean;
  /** Tooltip for the trigger; defaults to `label`. */
  readonly tip?: string;
  readonly menuClass?: string;
  readonly onOpen?: () => void;
  /** Receives a handle for opening the menu from elsewhere (a shortcut, say). */
  readonly controller?: (handle: { readonly open: () => void; readonly close: () => void }) => void;
  /** The menu's items, drawn while it is open, with the provider's `h` and what closes it. */
  readonly children: (h: LiveH, close: () => void) => Content;
}

/** A button that opens a menu of `menuitem`/`option` elements; an item whose `aria-keyshortcuts` is a letter is picked by that letter. */
export const PopoverPart = definePart<PopoverProps>("popover", PopoverFallback);

export interface SearchFieldProps {
  readonly value: string;
  readonly onInput: (value: string) => void;
  readonly placeholder: string;
  /** Its accessible name. */
  readonly label: string;
  /** Keys it does not handle itself: Escape with text in it clears it. */
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly ref?: (input: HTMLInputElement) => void;
  /** The page's controls after the field: a filter menu, a count. */
  readonly children?: Content;
}

/**
 * A page's search (the settings sections'): an underlined field with an icon, and room for the page's controls.
 * Its fallback is a plain search input.
 */
export const SearchFieldPart = definePart<SearchFieldProps>("search-field", SearchFieldFallback);

/** A line of a `SearchList`: an option, or a line between options that is none. */
export type SearchListRow =
  /** A section's name, before its options. */
  | { readonly type: "heading"; readonly label: string }
  /** A line that is no option: a search on its way, why one failed, what was left out. */
  | { readonly type: "note"; readonly label: string }
  /** An option: `index` is its place among the options (from 0), `content` draws what is in it, and `class` is added to its own. */
  | { readonly type: "option"; readonly index: number; readonly content: (h: LiveH) => Content; readonly class?: string };

export interface SearchListProps {
  /** Its accessible name; or `labelledBy`, the id of an element in `heading` that names it. */
  readonly label?: string | undefined;
  readonly labelledBy?: string | undefined;
  /** Added to its panel's classes (`.palette`). */
  readonly class?: string;
  /** Out of sight, its field kept for focus to come back to: something shows over it (a form's dialog). */
  readonly behind?: boolean | undefined;
  /** Above the field: a title, or the question asked. */
  readonly heading?: Content;
  /** Before the field (an icon, a back button, a spinner), and after it. */
  readonly lead?: Content;
  readonly trail?: Content;
  /** What is typed. `fieldLabel` names the field; `secret` hides what is typed. */
  readonly value: string;
  readonly onInput: (value: string) => void;
  readonly fieldLabel: string;
  readonly placeholder?: string | undefined;
  readonly secret?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly field?: (input: HTMLInputElement) => void;
  /** Under the field: what a question is about. */
  readonly detail?: Content;
  readonly rows: readonly SearchListRow[];
  /** Under the rows: why there are no options, or no more (nothing matches, a path that is not there). */
  readonly empty?: string | undefined;
  /** The list's element while it has rows. */
  readonly list?: (list: HTMLElement) => void;
  /** The active option, which Enter picks: the keys and the pointer move it (`onActive`), and it stays in view. */
  readonly active: number;
  readonly onActive: (index: number) => void;
  /** An option clicked, or named by its quick key (`quick`: mod+1 … mod+9, which may name one past the last). */
  readonly onPick: (index: number, quick: boolean) => void;
  /** Enter: the active option, or what is typed where there is none. */
  readonly onSubmit: () => void;
  /** Escape. */
  readonly onEscape: () => void;
  /** A press on the backdrop. */
  readonly onClose: () => void;
  /** Keys before the list's own: one it handles (`preventDefault`) goes no further. */
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  /** Under the list: what its keys do. */
  readonly footer?: Content;
}

/**
 * A searchable list over the page, as the command palette is: a field, the options for what is typed, and what the
 * keys do. Its keys are every search list's (`listKey`: ↑ and ↓ move, round past the ends, and mod+1 … mod+9 pick),
 * PgUp and PgDn move eight, Enter submits, Escape is the caller's, and Tab stays in it. While ⌘ (Ctrl off macOS) is held,
 * the first nine options show the keys that pick them. It takes the focus when it opens and gives it back when it closes.
 * While it shows it holds back the page's keys (`holdModal` in `@lemma/frame`), as the `dialog` part does.
 */
export const SearchListPart = definePart<SearchListProps>("search-list");

export interface CopyButtonProps {
  /** What it puts on the clipboard. */
  readonly text: string;
  /** Its accessible name and tooltip: `Copy response`. */
  readonly label: string;
  readonly class?: string;
  /** What it shows until it has copied: `copy`, or another (`link`, for an address). */
  readonly icon?: IconName;
}

/** An icon button that copies its text and says for a moment whether that worked. */
export const CopyButtonPart = definePart<CopyButtonProps>("copy-button");

export interface ToggleProps {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: (checked: boolean) => void;
}

/** An on/off switch. Its fallback is a plain checkbox. */
export const TogglePart = definePart<ToggleProps>("toggle", ToggleFallback);

export interface SettingRowProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly children: Content;
}

export const SettingRowPart = definePart<SettingRowProps>("setting-row");

export interface SegmentedProps {
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (value: string) => void;
}

/** One of a few options, side by side. */
export const SegmentedPart = definePart<SegmentedProps>("segmented", SegmentedFallback);

export interface ConfigFormProps {
  readonly fields: readonly ConfigField[];
  readonly config: ConfigValues | undefined;
  /** Where the fields are written, for the note under the form; none for a form whose values go elsewhere (a question's answer). */
  readonly file?: string | undefined;
  /**
   * Refuses edits, as while a change elsewhere is under way. Its controls stay enabled (`aria-disabled`, a text field
   * read-only), as they do while a field of its own saves: disabling the one with focus would drop it to the page.
   */
  readonly disabled?: boolean;
  /** Saves fields, reporting what failed itself; a rejection shows as the field's error. */
  readonly onSave: (values: Readonly<Record<string, unknown>>) => Promise<void>;
}

/**
 * A plugin's settings, projected from its config Schema, or any values asked for so (a `form` question). Its fallback
 * is a text input per field, read as `lemma plugins config` reads a value. What was typed, a field's error, and a save
 * under way are the form's own, by field key. A caller that shows the form for another plugin or question in the same
 * place keys it by that one, so another plugin's field of the same key starts afresh. The Plugins page keys its tab's
 * body by plugin, and the questions dialog keys each question by its request.
 */
export const ConfigFormPart = definePart<ConfigFormProps>("config-form", ConfigFormFallback);

export type IconName =
  | "plus"
  | "stop"
  | "send"
  | "chevron"
  | "chevron-down"
  | "check"
  | "x"
  | "key"
  | "puzzle"
  | "copy"
  | "code"
  | "image"
  | "alert"
  | "sidebar"
  | "menu"
  | "log"
  | "refresh"
  | "external"
  | "file"
  | "folder"
  | "folder-open"
  | "filter"
  | "search"
  | "folder-plus"
  | "pen-square"
  | "gear"
  | "git-branch"
  | "worktree"
  | "laptop"
  | "star"
  | "more"
  | "pin"
  | "pin-off"
  | "question"
  | "archive"
  | "history"
  | "grid"
  | "trash"
  | "pencil"
  | "brain"
  | "chat"
  | "trajectory"
  | "command"
  | "terminal"
  | "hammer"
  | "plug"
  | "sliders"
  | "palette"
  | "arrow-left"
  | "redo"
  | "undo"
  | "link"
  | "skip"
  | "maximize"
  | "minimize"
  | "spinner"
  | "agent"
  | "bell";

export interface IconProps {
  readonly name: IconName;
  readonly class?: string;
  /** For icons with a filled state (star). */
  readonly filled?: boolean;
}

/**
 * Every icon, by name: one part, so a set replaces them all and can fall back to the defaults (`api.defaults.Icon`).
 * Its fallback is a text glyph.
 */
export const IconPart = definePart<IconProps>("icon", IconFallback);

export interface FileIconProps {
  /** The file's path or name; only its name is read. */
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly class?: string;
}

/**
 * The icon for a file or folder, wherever one is named (the composer's `@`
 * menu, a tool call's path). `kit`'s default is the plain `file` and `folder`
 * icons; the `file-icons` plugin draws each file's type, first among the
 * defaults (order -1), so a replacement replaces either.
 */
export const FileIconPart = definePart<FileIconProps>("file-icon");

export interface AvatarProps {
  /** What the picture is drawn from: an agent's session id. The same seed draws the same picture everywhere. */
  readonly seed: string;
  /** Its width and height in px; 16 when absent. */
  readonly size?: number;
  readonly class?: string;
}

/**
 * An agent's picture, wherever one is named (the chat, the sidebar, above the composer): `kit`'s default is an
 * identicon of its seed (`identicon`), as GitHub draws a new account's, so each agent is told apart at a glance with
 * nothing chosen or stored. A replacement draws them all its own way.
 */
export const AvatarPart = definePart<AvatarProps>("avatar");

export interface PictureProps {
  readonly src: string | undefined;
  /** The image for a dark theme, where it has one of its own. */
  readonly dark?: string | undefined;
  /** Drawn while there is no image, or it fails to load (an address that is gone, an image that is not one). */
  readonly fallback: Content;
}

/**
 * An image from an address a plugin or person gives (an MCP server's icon): fetched once in view, without telling its
 * host the page it is on, styled by the plugin drawing it through its own class.
 */
export const PicturePart = definePart<PictureProps>("picture");

export interface SvgDropProps {
  readonly class?: string;
  /** Its accessible name, when what it holds gives none. */
  readonly label?: string;
  readonly tip?: string;
  /** The file's text, read and checked (`readSvg`). */
  readonly onSvg: (svg: string) => void;
  /** What is wrong with a file that is not one to take; nothing once one is. */
  readonly onProblem: (problem: string | undefined) => void;
  /** What it holds: the image, or words. */
  readonly children: Content;
}

/** A button that takes an SVG file of the person's own, picked with a click or dropped on it; `data-over` while a file is dragged over it. */
export const SvgDropPart = definePart<SvgDropProps>("svg-drop");

export interface MenuItemProps {
  readonly label: string;
  /** Closes the menu it is in. */
  readonly close: () => void;
  readonly run: () => void;
  /** Drawn in the error color: it destroys something. */
  readonly danger?: boolean;
  /** Drawn before the label. */
  readonly icon?: IconName;
  /** Muted words after the label: a path, a count. Nothing shows when it is empty. */
  readonly hint?: string | undefined;
  /**
   * Makes it one choice of several (role `menuitemradio`), and whether it is the one chosen. A checkmark shows in the
   * icon's place while it is checked.
   */
  readonly checked?: boolean;
  /** Its tooltip. */
  readonly tip?: string | undefined;
}

/** A row of a popover's menu (`Popover`): picking it closes the menu, then runs. */
export const MenuItemPart = definePart<MenuItemProps>("menu-item");

/** What deleting one thing in place says once it asks: one wording wherever it does (a row, a header, a thread's menu). */
export const CONFIRM_DELETE = "Confirm delete";

export interface ConfirmDeleteProps {
  /** Its accessible name, naming what it deletes: `Delete Fix the flaky test`. */
  readonly label: string;
  /** Its tooltip at rest; `Delete` when absent. */
  readonly tip?: string;
  /** Why it cannot delete now (a turn runs in the thread): said in its tooltip, and it does not arm. */
  readonly blocked?: string | undefined;
  /** Told as it arms and disarms, so a row keeps it shown while it asks. */
  readonly onArmed?: (armed: boolean) => void;
  readonly onConfirm: () => void;
}

/**
 * Deletes one thing after asking in place: a button whose first press arms it (`CONFIRM_DELETE` its tooltip) and whose
 * second runs `onConfirm`; leaving it, or Escape, disarms it. Many things at once, or one whose loss takes more with it
 * (a profile, with all its data), ask in a dialog instead, which says what goes and what stays.
 */
export const ConfirmDeletePart = definePart<ConfirmDeleteProps>("confirm-delete");

export const Markdown = partView(MarkdownPart);

export const Dialog = partView(DialogPart);

export const Popover = partView(PopoverPart);

export const Toggle = partView(TogglePart);

export const SearchField = partView(SearchFieldPart);

export const SearchList = partView(SearchListPart);

export const CopyButton = partView(CopyButtonPart);

export const SettingRow = partView(SettingRowPart);

export const Picture = partView(PicturePart);

export const SvgDrop = partView(SvgDropPart);

export const MenuItem = partView(MenuItemPart);

export const ConfirmDelete = partView(ConfirmDeletePart);

/** Typed by its options' values; the part itself takes strings. */
export const Segmented = partView(SegmentedPart) as unknown as <T extends string>(
  h: LiveH,
  props: {
    readonly label: string;
    readonly value: T;
    readonly options: readonly { readonly value: T; readonly label: string }[];
    readonly onChange: (value: T) => void;
  },
) => Content;

export const ConfigForm = partView(ConfigFormPart);

export const Icon = partView(IconPart);

/** A file's or folder's icon (the `file-icon` part). */
export const FileTypeIcon = partView(FileIconPart);

/** An agent's picture (the `avatar` part). */
export const Avatar = partView(AvatarPart);

// Each icon by name, drawn through the `icon` part: `PlusIcon(h)`.
export const PlusIcon = (h: LiveH) => Icon(h, { name: "plus" });

export const StopIcon = (h: LiveH) => Icon(h, { name: "stop" });

export const SendIcon = (h: LiveH) => Icon(h, { name: "send" });

export const ChevronIcon = (h: LiveH, props: { readonly class?: string } = {}) => Icon(h, { name: "chevron", ...props });

export const ChevronDownIcon = (h: LiveH) => Icon(h, { name: "chevron-down" });

export const CheckIcon = (h: LiveH) => Icon(h, { name: "check" });

export const XIcon = (h: LiveH) => Icon(h, { name: "x" });

export const KeyIcon = (h: LiveH) => Icon(h, { name: "key" });

export const PuzzleIcon = (h: LiveH) => Icon(h, { name: "puzzle" });

export const CopyIcon = (h: LiveH) => Icon(h, { name: "copy" });

export const CodeIcon = (h: LiveH) => Icon(h, { name: "code" });

export const ImageIcon = (h: LiveH) => Icon(h, { name: "image" });

export const AlertIcon = (h: LiveH) => Icon(h, { name: "alert" });

export const SidebarIcon = (h: LiveH) => Icon(h, { name: "sidebar" });

export const MenuIcon = (h: LiveH) => Icon(h, { name: "menu" });

export const LogIcon = (h: LiveH) => Icon(h, { name: "log" });

export const RefreshIcon = (h: LiveH) => Icon(h, { name: "refresh" });

export const ExternalIcon = (h: LiveH) => Icon(h, { name: "external" });

export const FileIcon = (h: LiveH) => Icon(h, { name: "file" });

export const FolderIcon = (h: LiveH) => Icon(h, { name: "folder" });

export const FolderOpenIcon = (h: LiveH) => Icon(h, { name: "folder-open" });

export const FilterIcon = (h: LiveH) => Icon(h, { name: "filter" });

export const SearchIcon = (h: LiveH) => Icon(h, { name: "search" });

export const FolderPlusIcon = (h: LiveH) => Icon(h, { name: "folder-plus" });

export const PenSquareIcon = (h: LiveH) => Icon(h, { name: "pen-square" });

export const GearIcon = (h: LiveH) => Icon(h, { name: "gear" });

export const GitBranchIcon = (h: LiveH) => Icon(h, { name: "git-branch" });

export const WorktreeIcon = (h: LiveH) => Icon(h, { name: "worktree" });

export const LaptopIcon = (h: LiveH) => Icon(h, { name: "laptop" });

export const StarIcon = (h: LiveH, props: { readonly filled?: boolean } = {}) => Icon(h, { name: "star", ...props });

export const MoreIcon = (h: LiveH) => Icon(h, { name: "more" });

export const PinIcon = (h: LiveH) => Icon(h, { name: "pin" });

export const PinOffIcon = (h: LiveH) => Icon(h, { name: "pin-off" });

export const QuestionIcon = (h: LiveH) => Icon(h, { name: "question" });

export const ArchiveIcon = (h: LiveH) => Icon(h, { name: "archive" });

export const HistoryIcon = (h: LiveH) => Icon(h, { name: "history" });

export const GridIcon = (h: LiveH) => Icon(h, { name: "grid" });

export const TrashIcon = (h: LiveH) => Icon(h, { name: "trash" });

export const PencilIcon = (h: LiveH) => Icon(h, { name: "pencil" });

export const BrainIcon = (h: LiveH) => Icon(h, { name: "brain" });

export const ChatIcon = (h: LiveH) => Icon(h, { name: "chat" });

export const TrajectoryIcon = (h: LiveH) => Icon(h, { name: "trajectory" });

export const CommandIcon = (h: LiveH) => Icon(h, { name: "command" });

export const TerminalIcon = (h: LiveH) => Icon(h, { name: "terminal" });

export const HammerIcon = (h: LiveH) => Icon(h, { name: "hammer" });

export const PlugIcon = (h: LiveH) => Icon(h, { name: "plug" });

export const SlidersIcon = (h: LiveH) => Icon(h, { name: "sliders" });

export const PaletteIcon = (h: LiveH) => Icon(h, { name: "palette" });

export const ArrowLeftIcon = (h: LiveH) => Icon(h, { name: "arrow-left" });

export const RedoIcon = (h: LiveH) => Icon(h, { name: "redo" });
export const UndoIcon = (h: LiveH) => Icon(h, { name: "undo" });
export const LinkIcon = (h: LiveH) => Icon(h, { name: "link" });

export const SkipIcon = (h: LiveH) => Icon(h, { name: "skip" });

export const MaximizeIcon = (h: LiveH) => Icon(h, { name: "maximize" });

export const MinimizeIcon = (h: LiveH) => Icon(h, { name: "minimize" });

export const AgentIcon = (h: LiveH) => Icon(h, { name: "agent" });

export const Spinner = (h: LiveH) => Icon(h, { name: "spinner" });

export const BellIcon = (h: LiveH) => Icon(h, { name: "bell" });

const iconViews = new Map<IconName, SlotComponent>();
/**
 * The icon `name` as a component, for where an icon is handed over as data (a menu action's, a palette source's),
 * drawn there with `Isolated` or `Contained`. One per name, so each draw of it is the same component.
 */
export const iconView = (name: IconName): SlotComponent => {
  let found = iconViews.get(name);
  if (found === undefined) iconViews.set(name, (found = view(`Icon:${name}`, (h) => Icon(h, { name }))));
  return found;
};
