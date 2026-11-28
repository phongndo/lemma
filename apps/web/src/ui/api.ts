import { Schema } from "effect";
import * as ui from "@effect/ui";
import * as html from "@effect/ui/html";
import { AgentChannels } from "@lemma/agent";
import { CommandChannels } from "@lemma/commands";
import { LlmChannels } from "@lemma/llm";
import { SessionChannels } from "@lemma/sessions";
import { FileChannels, WorkspaceChannels } from "@lemma/workspace";
import { defineRoute, isRoute } from "@lemma/router";
import * as defaults from "@lemma/look-kit/defaults";
import { copyText } from "@lemma/web/clipboard";
import { currentTheme, currentToken, onLookChange, onThemeChange, paint, tokenColor, unpaint } from "@lemma/web/paint";
import { action, defineSlot, defineWebPlugin, definePart, extendWebPlugin, lazyViews, live, local, perform, provide, ref, run, view } from "@lemma/web";
import * as reactive from "@lemma/web/reactive";
import type { Part } from "@lemma/web";
import { bundled } from "../bundled.ts";
import { contracts } from "./contracts.ts";

/**
 * What a web half's default export receives when it is a function: the page's
 * own module instances, so a plugin shares the page's atoms (`reactive`), its
 * Effect UI (`ui`, `html`), and the contracts' tags with the app, and needs no
 * build step: views are Effect UI's builders, plain function calls.
 *
 *   export default ({ defineWebPlugin, view, contracts: { Slots, Actions } }) =>
 *     defineWebPlugin({ id: "hello", requires: { slots: Slots }, setup: ({ slots }, plugin) => { … } });
 */
export const api = {
  defineWebPlugin,
  /** A component of no state of its own that follows the atoms it reads: most of a plugin's views (`@lemma/web`'s `view`). */
  view,
  /** What a component with a Model of its own spreads in to follow atoms too, and an instance's own atoms. */
  live,
  local,
  /** A mount that hands a view its element, for a widget that works on the DOM itself. */
  ref,
  /** Components from a module loaded on their first draw, apart from the page's first script ("Views loaded on demand" in docs/views.md). */
  lazyViews,
  /** The page's atoms: `state`, `computed`, `effect`, `get`, `set`, … (`@lemma/web/reactive`). */
  reactive,
  /**
   * Actions through Effect UI (`@lemma/web`'s data module, "Actions" in docs/views.md): `action` declares one,
   * `perform` implements it with the plugin's own `plugin.action`, `provide` gives it to a component and everything
   * under it, and a view issues one with `run`.
   */
  data: { action, perform, provide, run },
  /** A plugin made from another's definition, such as a bundled one's: a replacement that keeps the original's later updates. */
  extendWebPlugin,
  /**
   * The bundled plugins by id: what a replacement with the same id wraps (`extendWebPlugin`) rather than copies. The
   * runtime (`Client`, `Slots`, `Router`, `Notify`, `HostPlugins`, `Interactions`, `WebPlugins`, `PageTrace`) is not among them:
   * the app provides it, and no plugin replaces or provides it. Requiring it is as before, by its tag in `contracts`.
   */
  bundled: Object.fromEntries(bundled.map((plugin) => [plugin.id, plugin])),
  defineSlot,
  /**
   * The bundled domains' channels, as each domain's contract declares them: what
   * the bundled plugins reach the host's sessions, agent, models, workspace,
   * files, and commands through, with `Client`. A web half passes one to
   * `client.channel.call` or `client.follow` to have its payload and results
   * go through its schemas (`client.channel.call(channels.SessionChannels.list, {})`);
   * by id, they are plain JSON.
   */
  channels: { SessionChannels, AgentChannels, LlmChannels, WorkspaceChannels, FileChannels, CommandChannels },
  /** A route of the plugin's own (`/notes/:id`), for a `Pages` item; links to it are `router.href(route, params)`. */
  defineRoute,
  /** Narrows `router.match()` to a route, with its typed params and search. */
  isRoute,
  /** A new part, for a plugin's own replaceable pieces; `parts.partView` draws one. It has no fallback: the plugin provides it. */
  definePart: <P extends Record<string, any>>(name: string): Part<P> => definePart<P>(name),
  /** Every contract by its name: the runtime's and each domain's web contract, as `ui/contracts.ts` lists them by module. */
  contracts,
  /**
   * The page's look (see "the look" in the contracts): `paint` applies a scheme and tokens for an owner, as the
   * bundled `appearance` does, remembered so the next load shows it before plugins start, and `unpaint` stops; a
   * replacement for `appearance` uses these to take its place. The rest read the look for a renderer that does
   * not draw with CSS: `tokenColor` gives a token as a plain color, and `onLookChange` says when to draw again.
   */
  look: { paint, unpaint, currentTheme, onThemeChange, currentToken, tokenColor, onLookChange },
  /** Effect UI (`@effect/ui`: `Component`, `UiSchema`, `Subscription`, `Mount`, `Command`, …) and its HTML host (`@effect/ui/html`: `Html`). */
  ui,
  html,
  /**
   * The parts as the bundled plugins draw them, each following whatever replaces it (`Icon`, `Dialog`, `PlusIcon`,
   * `ChatTool`, …); `Contained`, `Each`, and `First` draw a slot's items, each contained, and `partView` draws a
   * plugin's own part. The same namespace as `contracts`, where each view sits beside its part.
   */
  parts: contracts,
  /** The bundled implementations of the shared parts, to wrap or fall back to from a replacement. */
  defaults: {
    ConfigForm: defaults.ConfigForm,
    CopyButton: defaults.CopyButton,
    Dialog: defaults.Dialog,
    FileIcon: defaults.PlainFileIcon,
    Icon: defaults.DefaultIcon,
    icons: defaults.icons,
    Markdown: defaults.Markdown,
    Popover: defaults.Popover,
    ProviderLogo: defaults.ProviderLogo,
    Segmented: defaults.Segmented,
    SettingRow: defaults.SettingRow,
    Toggle: defaults.Toggle,
    SearchField: defaults.SearchField,
  },
  copyText,
  /** Effect's Schema, as it is: to declare a config and a route's params and search. */
  Schema,
};

/** What a web half's default export receives (not `WebApi`, the version key a plugin requires). */
export type WebHalfApi = typeof api;
