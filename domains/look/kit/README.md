# look.kit

The shared parts' defaults that every view draws with: markdown, dialogs,
menus, switches, search fields and lists, copy buttons, setting rows, choices,
settings forms, icons, file icons, and provider logos. Adds a default in the
phase `default`, with the id `kit.<part>` (`kit.dialog`), to each part
[`@lemma/look`](../contract/src/parts.ts) declares (`MarkdownPart`,
`DialogPart`, `PopoverPart`, `TogglePart`, `SearchFieldPart`, `SearchListPart`,
`CopyButtonPart`, `SettingRowPart`, `SegmentedPart`, `ConfigFormPart`,
`IconPart`, `FileIconPart`) and to `ProviderLogoPart`
([`@lemma/llm/web`](../../llm/contract/src/web/parts.ts)). No config. Its
components are also `@lemma/look-kit/defaults`, which the web app hands web
halves as `api.defaults`, to wrap or fall back to.

## Behavior

- **Replacing it.** A plugin replaces one part everywhere by adding an item
  that names no phase. One with the id `look.kit` replaces all of them, and a
  part it leaves out draws as though `look.kit` were off.
- **With it off**, a part with a plain fallback
  ([`fallbacks.ts`](../contract/src/fallbacks.ts)) draws native markup:
  `IconPart` a text glyph, `TogglePart` a checkbox, `SegmentedPart` a select,
  `SearchFieldPart` a search input, and `ConfigFormPart` a text input per
  field. The other parts draw nothing, and file icons show only while
  `look.file-icons` runs.
- **The always-on plugins** (`frame.shell`, `frame.pages`, `settings.page`,
  `settings.plugins`) draw only parts with a fallback. So with `look.kit` off
  the Plugins page still searches, switches plugins, and edits their settings.
- **Its stylesheet leaves with it.** `kit.css` styles the defaults in the
  `plugins` layer's `parts` sublayer, under the views' own rules, so a view
  restyles a part where it draws it. A replacement that draws `api.defaults`
  with `look.kit` off brings its own styles. The stylesheet declares the parts'
  own tokens: `--shadow-popover`, `--switch-knob`, and `--switch-knob-shadow`.
- **Focus and menus.** The dialog and the popover focus the first
  `[data-autofocus]` element in what they show (the dialog an `[autofocus]`
  one too). The popover's keys move over its `menuitem`, `menuitemradio`, and
  `option` elements. A replacement keeps both, or plugins' dialogs and menus
  lose their focus and keys.
- **One menu at a time.** Opening a popover's menu closes any other open
  menu, the kit's or `api.defaults`'. A menu opened from inside the one it
  replaces gives focus back where that menu would have.
- **Focus goes back past a replaced modal.** A dialog or search list that
  replaces another, as the next of two questions does, gives focus back to
  what had it before the first.
- **Menus and dialogs draw over the page.** The dialog, the search list, and
  the popover's menu draw at the end of the page's body (`Portal` from
  `@lemma/web`), in a `[data-portal]` element, and leave a hidden `span` where
  they are drawn; the popover's is in its trigger. The popover and the SVG drop
  are made in the kit's setup with its handle, so what they listen to is the
  kit's; `api.defaults`' own use the running kit's handle, or listen themselves
  while it is off.
- **Markdown.** The default renders blocks from `createBlockLexer`
  (`@lemma/look`), already sanitized. It keeps the DOM of each block whose
  source is unchanged, so a streaming message redraws only its tail and a
  selection in earlier text survives. Fenced code goes to the first
  `CodeBlocks` renderer that takes its language. A replacement that skips
  `CodeBlocks` drops highlighting and diagrams.
