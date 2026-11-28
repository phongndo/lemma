/*
 * The web app's contracts. Capabilities are services one plugin provides and
 * others require; slots are places any number of plugins contribute to; parts
 * are the replaceable pieces plugins draw with. The runtime's contracts (the
 * connection, slots, the router, messages, the plugins, questions:
 * `runtime.ts`, re-exported here) are the app's own; every other capability,
 * and every slot item, comes from a plugin. Every bundled plugin is written
 * against these alone, so any of them can be replaced by a plugin that
 * provides the same capability or fills the same slot. Keys are namespaced
 * `lemma-web/…`.
 *
 * A few contracts are in the DOM rather than in code, because every plugin's
 * markup takes part in them:
 * - `data-tip` on an element is its tooltip (drawn by the `tooltips` plugin).
 * - `data-theme` (`light`/`dark`) on `<html>` is the resolved scheme, and
 *   custom properties on its `style` (a theme's `--bg`, `--accent`,
 *   `--font-ui`, the `--content` width) are tokens set over the stylesheets'
 *   own; the `appearance` plugin sets them (through `@lemma/web/paint`), and
 *   stylesheets and renderers (diagrams) read them. A `data-theme` on another
 *   element gives it that scheme's own tokens, for a preview (see "the look").
 * - `data-fragment` on a `display: contents` span marks a view's several nodes
 *   drawn together (`view`): a child selector (`>`, `:last-child`) in a
 *   stylesheet looks through it (`.row > [data-fragment] > .chip`) where a
 *   plugin's markup may sit inside one. `data-portal` marks a `Portal`'s
 *   container at the end of `<body>`, which holds a menu or a dialog drawn
 *   outside its caller's markup.
 * - `aria-expanded` on a button marks a disclosure: the chat keeps it in place
 *   when it opens instead of following new output.
 * - `data-motion` on an element keeps its animation when the person asks for
 *   less motion (`prefers-reduced-motion`), which otherwise ends every
 *   animation and transition at once: it marks motion that shows a state (a
 *   spinner, a working pulse), slowed by its own stylesheet's rule rather than
 *   stopped.
 * - `data-titlebar` on the shell's `.app` means the page fills a desktop
 *   window whose own controls overlay its top (`env(titlebar-area-*)`): at the
 *   left on macOS, at the right on Windows and Linux. The bar atop each column
 *   is then the window's title bar: it is `--head-height` tall (the foundation's
 *   token, which the controls are centered in) and marks itself `app-region:
 *   drag`. The shell sets `--titlebar-inset` on the column under the controls
 *   at the left (the sidebar, or the main column when the sidebar is hidden or
 *   a drawer), the room its bar leaves there, and `--titlebar-inset-end` on the
 *   main column, the room its rightmost bar leaves at the right.
 * - `window.lemmaDesktop`, in a desktop window, is its app's bridge
 *   (`apps/desktop/src/preload.cjs`): `ownsHost` when the app started the
 *   host, and `reload()` for that case, which restarts it (see the desktop
 *   README). The `reload` plugin uses it; a replacement can too. Its
 *   `deepLinkScheme` is the scheme of the links that open the app (`lemma`, a
 *   checkout's `lemma-dev`), which `llm.client` offers a sign-in back to. Its
 *   `openProfile(name)` shows another profile in a window of its own, starting
 *   its host when none runs; the `profiles.switcher` plugin uses it. Its
 *   `relaunch()` quits the app, asking first as Quit does, and opens it again,
 *   as the release Homebrew's cask installed; the `release.updates` plugin uses
 *   it. Its
 *   `browser` lets the page hold Chromium pages (`<webview>` elements in its
 *   `partition`): `forwardKeys(bindings)` names the app's bindings a page with
 *   focus hands on (they arrive as a `keydown` where focus is), and
 *   `onOpen(listener)` hears a page open a link in a new tab. The
 *   `threads.browser` plugin uses it. Its `titleBar.setColors(background,
 *   symbols)` colors the window's controls on Windows and Linux (`#rrggbb`),
 *   as the shell does from the look.
 */

export * from "./runtime.ts";
export * from "./slots.ts";
export * from "./define.ts";
export * from "./parts.ts";
export { pluginById } from "./owner.ts";
export * from "./reactive.ts";
export * from "./live.ts";
