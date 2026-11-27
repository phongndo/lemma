import { KERNEL_LABEL, capabilityName, recoverable, usersOf } from "@lemma/contracts";
import type { PluginStatus } from "@lemma/contracts";
import { PluginTabs, PluginsFacts } from "@lemma/settings";
import type { PluginsFact } from "@lemma/settings";
import { Contained, effect, get, latest, local, on, ref, root, set, view } from "@lemma/web";
import type { View } from "@effect/ui";
import type { ClientService, LiveH, PluginsService, SlotsService, WebPluginsService } from "@lemma/web";
import { focusStep } from "@lemma/web/keys";
import { plural, tildePath } from "@lemma/web/format";
import { ChevronIcon, ConfigForm, SearchField, Segmented, Spinner, Toggle, XIcon } from "@lemma/look";
import {
  PLUGIN_FILTERS,
  dependentsOf,
  describeState,
  domainOf,
  groupPlugins,
  halvesOf,
  matchPlugins,
  pairHalves,
  replaces,
  summarizeDomain,
  waitingOn,
} from "./plugins.ts";
import type { KindedPlugin, PluginGroup, PluginKind } from "./plugins.ts";

/** One thing a view draws: an element, a component, text, or nothing. */
type Piece = View.Children<any, never>[number];
/** What a piece of a view draws: one thing, or a flat list of them. */
type Drawn = Piece | readonly Piece[];

/** Each app's runtime, as the summary heads its list. */
const KIND_HEADING: Readonly<Record<PluginKind, string>> = { web: "Web app", host: "Host" };

/** A tab's id in the `plugins.tabs` slot. */
export type Tab = string;

export interface Selection {
  readonly kind: PluginKind;
  readonly id: string;
}

export interface Confirmation extends Selection {
  readonly enabled: boolean;
  /** What else the change touches: the dependents that stop, or the provider that is replaced. */
  readonly others: readonly string[];
}

const sourceLabel = (plugin: PluginStatus): string | undefined => (plugin.source === "user" ? "yours" : plugin.source === "project" ? "project" : undefined);

const describeSource = (plugin: PluginStatus, kind: PluginKind, home: string | undefined): string => {
  switch (plugin.source) {
    case "bundled":
      return kind === "host" ? "Bundled with Lemma" : "Bundled with the web app";
    case "user":
      return `${tildePath(`${home ?? "~/.lemma"}/plugins`, home)}${plugin.shadows ? ", in place of the bundled plugin with this id" : ""}`;
    case "project":
      return `.lemma/plugins in this project${plugin.shadows ? ", in place of the bundled plugin with this id" : ""}`;
  }
};

/** How long the table waits for a selected row to be drawn before it gives up keeping it in view. */
const SETTLE_MS = 200;

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** Everything the inspector's parts share. */
export interface Inspector {
  readonly client: ClientService;
  readonly webPlugins: WebPluginsService;
  readonly slots: SlotsService;
  readonly services: Readonly<Record<PluginKind, PluginsService>>;
  readonly selected: () => Selection | undefined;
  readonly select: (next: Selection | undefined) => void;
  readonly tab: () => Tab;
  readonly setTab: (tab: Tab) => void;
  readonly confirming: () => Confirmation | undefined;
  readonly setConfirming: (next: Confirmation | undefined) => void;
  /** `<kind>:<id>` of the change running, which locks the others; "reload" while config reloads. */
  readonly busy: () => string | undefined;
  readonly restart: (kind: PluginKind, plugin: PluginStatus, force: boolean) => void;
  readonly toggle: (kind: PluginKind, plugin: PluginStatus, enabled: boolean) => void;
  readonly configure: (kind: PluginKind, plugin: PluginStatus, values: Readonly<Record<string, unknown>>) => Promise<void>;
  /** Runs `run` after `ms`, until the plugin stops; returns what cancels it. */
  readonly after: (ms: number, run: () => void) => () => void;
}

/** A plugin's id as a link that selects it; plain text for one this app does not know. */
export const pluginLink = (h: LiveH, inspector: Inspector, kind: PluginKind, id: string) =>
  inspector.services[kind].list().some((plugin) => plugin.id === id)
    ? h.button
        .class("link-button inspector-link")
        .on("click", () => (inspector.select({ kind, id }), undefined))
        .children(id)
    : h.span(id);

/** The plugins `ids` names, each a link (`pluginLink`); `none` is what shows when there are none. */
export const links = (h: LiveH, inspector: Inspector, kind: PluginKind, ids: readonly string[], none?: string): readonly Piece[] =>
  ids.length > 0 ? ids.flatMap((id, index) => [index > 0 ? ", " : "", pluginLink(h, inspector, kind, id)]) : [h.span.class("muted").children(none)];

/** Turning a plugin on or off, asking first when that stops or replaces others. */
const askToggle = (inspector: Inspector, kind: PluginKind, plugin: PluginStatus, enabled: boolean) => {
  const all = inspector.services[kind].list();
  const others = enabled ? replaces(all, plugin.id) : dependentsOf(all, plugin.id);
  if (others.length > 0) {
    inspector.setConfirming({ kind, id: plugin.id, enabled, others });
    return;
  }
  inspector.setConfirming(undefined);
  inspector.toggle(kind, plugin, enabled);
};

/** Restarts the plugin (`force`: a running one, with the plugins that need it); off while a change runs. */
const restartButton = (h: LiveH, inspector: Inspector, kind: PluginKind, plugin: PluginStatus, force: boolean) =>
  h.button
    .class("button small")
    .prop("disabled", inspector.busy() !== undefined)
    .on("click", () => (inspector.restart(kind, plugin, force), undefined))
    .children("Restart");

const confirm = (h: LiveH, inspector: Inspector, plugin: PluginStatus, pending: Confirmation, key: string) =>
  h.div
    .key(key)
    .class("plugin-confirm")
    .attrs({ role: "alertdialog", "aria-label": `Turn ${plugin.id} ${pending.enabled ? "on" : "off"}?` })
    .children(
      h.span(
        ...(pending.enabled
          ? ["Turning on ", h.b(plugin.id), ` turns off ${pending.others.join(", ")}, which provides the same thing; plugins using it restart.`]
          : ["Turning off ", h.b(plugin.id), ` also stops ${pending.others.join(", ")}. They start again when it does.`]),
      ),
      h.span.class("spacer"),
      h.button
        .class("button small")
        .on("click", () => (inspector.setConfirming(undefined), undefined))
        .children("Cancel"),
      h.button
        .class("button small")
        .on("click", () => {
          const { kind, enabled } = pending;
          inspector.setConfirming(undefined);
          inspector.toggle(kind, plugin, enabled);
          return undefined;
        })
        .children(pending.enabled ? "Turn on" : "Turn off"),
    );

interface DomainRowProps {
  readonly group: PluginGroup;
  readonly open: boolean;
  readonly stop: boolean;
  readonly onToggle: () => void;
}

/**
 * A domain's row: its plugins folded into one line, which a click, Enter, or Space opens and closes (→ opens, ← folds).
 * It takes the keyboard's focus as the table's arrow keys move through it (`data-nav`).
 */
const DomainRow = view<DomainRowProps>("DomainRow", (h, props, model) => {
  const now = latest(model, "props", props);
  const summary = summarizeDomain(props.group);
  return h.div
    .class("inspector-row inspector-domain", props.open && "open")
    .attrs({ role: "row", "aria-expanded": String(props.open), tabindex: props.stop ? "0" : "-1", "data-nav": `domain:${props.group.domain}` })
    .on("click", () => (props.onToggle(), undefined))
    .onMount(
      ref<HTMLElement>((element) => {
        // Its own listener: the keys it takes go no further, to the table's, which would move from it.
        const keydown = (event: KeyboardEvent) => {
          const current = now();
          const wants =
            event.key === "Enter" || event.key === " " ? !current.open : event.key === "ArrowRight" ? true : event.key === "ArrowLeft" ? false : undefined;
          if (wants === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          if (wants !== current.open) current.onToggle();
        };
        element.addEventListener("keydown", keydown);
        return () => element.removeEventListener("keydown", keydown);
      }),
    )
    .children(
      h.span
        .class("inspector-name")
        .attr("role", "rowheader")
        .children(
          // The chevron turns in its own box: an icon's fallback, with look.kit off, takes no class.
          h.span.class("chevron").children(ChevronIcon(h)),
          h.span.class(`state-dot state-${summary.tone}`),
          h.span.class("plugin-id").children(props.group.domain),
          h.span.class("muted").children(String(props.group.entries.length)),
          summary.yours > 0 ? h.span.class("tag").children(summary.yours === props.group.entries.length ? "yours" : `${summary.yours} yours`) : null,
        ),
      h.span.class("inspector-kind muted").attr("role", "cell").children(summary.kinds),
      h.span
        .class(`inspector-state tw:truncate state-text-${summary.tone === "failed" ? "failed" : "active"}`)
        .attr("role", "cell")
        .children(summary.state),
      h.span.attr("role", "cell"),
    );
});

const navKey = (entry: KindedPlugin) => `${entry.kind}:${entry.plugin.id}`;

/** A plugin's row, and the question its switch asks; `nested` under its domain's; `stop`, the table's one Tab stop. */
const row = (h: LiveH, inspector: Inspector, entry: KindedPlugin, stop: boolean, nested = false): Piece[] => {
  const plugin = entry.plugin;
  /** The half whose state the row shows: the first half, unless it runs and its other half does not. */
  const pair = entry.pair?.plugin;
  const shownState = pair !== undefined && plugin.state === "active" && pair.state !== "active" ? pair : plugin;
  const kind = entry.kind;
  const key = navKey(entry);
  const selected = inspector.selected()?.id === plugin.id;
  const confirming = inspector.confirming();
  const pending = confirming?.id === plugin.id ? confirming : undefined;
  const domain = domainOf(plugin.id);
  const label = sourceLabel(plugin);
  return [
    h.div
      .key(key)
      .class("inspector-row", selected && "selected", !plugin.enabled && "off", nested && "nested")
      .attrs({ role: "row", "aria-selected": String(selected), tabindex: stop ? "0" : "-1", "data-key": key, "data-nav": key })
      .on("click", () => (inspector.select({ kind, id: plugin.id }), undefined))
      .children(
        h.span
          .class("inspector-name")
          .attr("role", "cell")
          .children(
            h.span.class(`state-dot state-${plugin.state}`),
            h.span.class("plugin-id").children(
              // Its section names the domain: the name stands out, and the id stays whole, as config rows write it.
              ...(domain === undefined ? [plugin.id] : [h.span.class("plugin-domain").children(`${domain}.`), plugin.id.slice(domain.length + 1)]),
            ),
            label === undefined ? null : h.span.class("tag").children(label),
          ),
        h.span
          .class("inspector-kind muted")
          .attr("role", "cell")
          .children(entry.pair === undefined ? KERNEL_LABEL[kind] : "host + web"),
        h.span.class(`inspector-state tw:truncate state-text-${shownState.state}`).attr("role", "cell").children(describeState(shownState)),
        h.span
          .class("inspector-controls")
          .attr("role", "cell")
          // A click among the controls is theirs, not the row's: it does not select the plugin.
          .on("click", () => undefined)
          .children(
            inspector.busy() === key ? Spinner(h) : null,
            recoverable(plugin) ? restartButton(h, inspector, kind, plugin, false) : null,
            h.span.attr("data-tip", plugin.locked ?? (plugin.enabled ? `Turn ${plugin.id} off` : `Turn ${plugin.id} on`)).children(
              Toggle(h, {
                label: `${plugin.id} on`,
                checked: plugin.enabled,
                disabled: plugin.locked !== undefined || inspector.busy() !== undefined,
                onChange: (enabled) => askToggle(inspector, kind, plugin, enabled),
              }),
            ),
          ),
      ),
    pending === undefined ? null : confirm(h, inspector, plugin, pending, `${key}:confirm`),
  ];
};

const facts = (h: LiveH, rows: readonly (readonly [string, Drawn | undefined])[]) =>
  h.dl
    .class("plugin-details inspector-facts")
    .children(
      rows
        .filter(([, value]) => value !== undefined && value !== false)
        .flatMap(([label, value]) => [h.dt.key(`dt:${label}`).children(label), h.dd.key(`dd:${label}`).children(value)]),
    );

export const overview = (h: LiveH, inspector: Inspector, kind: PluginKind, plugin: PluginStatus): Drawn => {
  const all = inspector.services[kind].list();
  const stops = dependentsOf(all, plugin.id);
  const waiting = waitingOn(all, plugin.id);
  const replaced = replaces(all, plugin.id);
  const fault = plugin.fault;
  return [
    fault === undefined ? null : h.pre.class("plugin-fault").children(fault.phase, fault.operation ? ` · ${fault.operation}` : "", ": ", fault.message),
    facts(h, [
      ["State", describeState(plugin)],
      [
        "Why",
        plugin.problem !== undefined
          ? `Left out: ${plugin.problem}`
          : plugin.haltedBy === undefined
            ? undefined
            : [
                plugin.state === "disabled" ? "Needs " : "Halted by ",
                pluginLink(h, inspector, kind, plugin.haltedBy),
                plugin.state === "disabled" ? ", which is off" : ", which failed",
              ],
      ],
      ["Source", describeSource(plugin, kind, inspector.client.info()?.home)],
      ["Version", plugin.version],
      ["Set in", plugin.scope === undefined ? undefined : `The ${plugin.scope} config file`],
      ["Locked", plugin.locked],
      ["Turning off", !plugin.enabled || plugin.locked !== undefined ? undefined : ["stops ", ...links(h, inspector, kind, stops, "nothing else")]],
      [
        "Replaces",
        plugin.enabled || replaced.length === 0 ? undefined : [...links(h, inspector, kind, replaced), " when turned on: they provide the same thing"],
      ],
      ["Waiting", plugin.enabled || waiting.length === 0 ? undefined : [...links(h, inspector, kind, waiting), " start when it does"]],
    ]),
    h.div
      .class("plugin-actions")
      .children(
        ...(recoverable(plugin)
          ? [restartButton(h, inspector, kind, plugin, false), h.span.class("muted small").children("Starts it again, with the plugins it halted.")]
          : []),
        ...(plugin.state === "active" && plugin.locked === undefined
          ? [
              restartButton(h, inspector, kind, plugin, true),
              h.span.class("muted small").children("Stops it and the plugins that need it, then starts them again."),
            ]
          : []),
      ),
  ];
};

export const settingsTab = (h: LiveH, inspector: Inspector, kind: PluginKind, plugin: PluginStatus): Drawn => {
  const file = `${plugin.configScope === "project" ? ".lemma/config.jsonc" : "config.jsonc"}, "plugins" › "${plugin.id}"`;
  if (!plugin.configFields?.length) return h.p.class("muted small").children("It takes no config.");
  return [
    ConfigForm(h, {
      fields: plugin.configFields,
      config: plugin.config,
      file,
      disabled: inspector.busy() !== undefined,
      onSave: (values) => inspector.configure(kind, plugin, values),
    }),
    h.details
      .class("inspector-raw")
      .children(
        h.summary(disclosure(h), "Effective config"),
        h.pre(JSON.stringify(plugin.config?.values ?? {}, null, 2)),
        plugin.config?.secretsSet.length ? h.p.class("muted small").children(`Set but not shown: ${plugin.config.secretsSet.join(", ")}`) : null,
      ),
  ];
};

export const faults = (h: LiveH, plugin: PluginStatus): Piece => {
  const records = plugin.faults ?? [];
  if (records.length === 0) return h.p.class("muted small").children(`No faults since ${plugin.fault === undefined ? "it" : "this page"} started.`);
  return h.ol
    .class("inspector-faults")
    .children(
      records.map((record) =>
        h.li
          .key(String(record.sequence))
          .children(
            h.div
              .class("inspector-fault-head")
              .children(
                h.span.class("mono").children(clock(record.at)),
                h.span.class("tag").children(record.phase, record.operation === undefined ? "" : ` · ${record.operation}`),
                h.span.class("muted small").children(`#${record.sequence}`),
              ),
            h.pre.class("plugin-fault").children(record.message),
          ),
      ),
    );
};

/** A plugin's line in the summary, drawn contained: one that throws leaves, a fault of the plugin that added it. */
const Fact = view<{ readonly fact: PluginsFact }>("PluginsFact", (h, props) => {
  const value = props.fact.value();
  return value === undefined ? null : [h.dt(props.fact.label), h.dd.attr("data-tip", props.fact.tip).children(value)];
});

const hostFacts = (h: LiveH, client: ClientService, slots: SlotsService, webPlugins: WebPluginsService): Piece => {
  const info = client.info();
  if (info === undefined) return null;
  const files = webPlugins.files();
  return h.dl.class("host-facts").children(
    h.dt("Host"),
    h.dd(`${location.host} · transport ${info.version}`),
    h.dt("Home"),
    h.dd(info.home),
    h.dt("Project"),
    h.dd(tildePath(info.cwd, info.home)),
    h.dt("Config"),
    h.dd
      .attr("data-tip", "Switches here write the user file; a plugin the project file sets is written there instead")
      .children('config.jsonc in Home · .lemma/config.jsonc in Project; one "plugins" row per plugin, for both its halves'),
    h.dt("Web app files"),
    h.dd
      .attr("data-tip", "Web halves load as web app plugins and stylesheets apply over the app's; a project's load only when it is trusted")
      .children(files.length === 0 ? "none in plugins/ in Home" : files.map((file) => `${file.source === "user" ? "~" : "."}/plugins/${file.name}`).join(", ")),
    h.dt("Composition"),
    h.dd.class("mono").attr("data-tip", info.composition.id).children(info.composition.id.slice(0, 16)),
    slots.list(PluginsFacts).map((fact) => Contained(h, { slot: PluginsFacts, item: fact, component: Fact, props: { fact } })),
  );
};

/** A disclosure's chevron, first in its `<summary>`: it turns as the disclosure opens, as a domain's row's does. */
const disclosure = (h: LiveH) => h.span.class("chevron").children(ChevronIcon(h));

/** What each app provides itself, and who uses each: the runtime plugins are written against, which has no row. */
const runtime = (h: LiveH, inspector: Inspector): Piece => {
  const kinds = (["web", "host"] as const).filter((kind) => inspector.services[kind].runtime().length > 0);
  return h.section.class("inspector-wiring inspector-runtime").children(
    h.h3("Runtime"),
    h.p.class("muted small").children("Provided by each app itself, for its plugins to require; none replaces it, and it has no switch."),
    kinds.map((kind) =>
      h.div
        .key(kind)
        .class("inspector-runtime-kind")
        .children(
          h.h4(KIND_HEADING[kind]),
          h.ul(
            inspector.services[kind].runtime().map((key) => {
              const users = usersOf(inspector.services[kind].list(), key);
              return h.li
                .key(key)
                .children(
                  h.details(
                    h.summary(
                      disclosure(h),
                      h.span.class("capability").attr("data-tip", key).children(capabilityName(key)),
                      h.span.class("muted").children(`used by ${plural(users.length, "plugin")}`),
                    ),
                    h.div.class("inspector-runtime-users").children(links(h, inspector, kind, users, "no plugin")),
                  ),
                );
            }),
          ),
        ),
    ),
    hostFacts(h, inspector.client, inspector.slots, inspector.webPlugins),
  );
};

/** With nothing selected: the composition as a whole. */
const summary = (h: LiveH, inspector: Inspector, entries: readonly KindedPlugin[]): Piece => {
  const count = (test: (plugin: PluginStatus) => boolean) => entries.filter((entry) => test(entry.plugin)).length;
  /** A count's row, left out at none. */
  const unlessNone = (count: number) => (count === 0 ? undefined : String(count));
  return h.div.class("inspector-summary").children(
    h.p.class("muted small").children("Select a plugin to see its state, wiring, settings, and faults."),
    facts(h, [
      ["Plugins", `${entries.length}: ${count((plugin) => plugin.state === "active")} running, ${count((plugin) => !plugin.enabled)} off`],
      ["Failed", unlessNone(count((plugin) => plugin.state === "failed"))],
      ["Waiting", unlessNone(count((plugin) => plugin.enabled && plugin.state === "disabled"))],
    ]),
    runtime(h, inspector),
  );
};

/** The selected plugin in detail. Its elements are keyed by the plugin's id, so a new selection starts fresh. */
const detail = (h: LiveH, inspector: Inspector, entry: KindedPlugin): Piece[] => {
  const id = entry.plugin.id;
  /** The half shown: the one the selection names, when the plugin has it. */
  const half = halvesOf(entry).find((candidate) => candidate.kind === inspector.selected()?.kind) ?? entry;
  const plugin = half.plugin;
  const kind = half.kind;
  const tabs = inspector.slots.list(PluginTabs).flatMap((tab) => {
    const label = tab.label(plugin, kind);
    return label === undefined ? [] : [{ id: tab.id, label, item: tab }];
  });
  /** The chosen tab, or the first when it has none for this plugin. */
  const current = tabs.find((tab) => tab.id === inspector.tab()) ?? tabs[0];
  // The same tab stays drawn, with its open disclosures and unsaved edits, while the plugin's status refreshes.
  const item = current?.item;
  return [
    h.header
      .key(`${id}:head`)
      .class("inspector-detail-head")
      .children(
        h.span.class(`state-dot state-${plugin.state}`),
        h.h2(plugin.id),
        entry.pair === undefined
          ? h.span.class("muted small").children(KERNEL_LABEL[kind], plugin.version === undefined ? "" : ` · ${plugin.version}`)
          : Segmented(h, {
              label: "Half",
              value: kind,
              options: halvesOf(entry).map((candidate) => ({ value: candidate.kind, label: KERNEL_LABEL[candidate.kind] })),
              onChange: (next) => inspector.select({ kind: next, id: plugin.id }),
            }),
        h.span.class("spacer"),
        h.span.class(`status-pill state-${plugin.state}`).children(describeState(plugin)),
        h.button
          .class("icon-button")
          .attr("aria-label", "Close details")
          .on("click", () => (inspector.select(undefined), undefined))
          .children(XIcon(h)),
      ),
    h.nav
      .key(`${id}:tabs`)
      .class("inspector-tabs")
      .attr("role", "tablist")
      .children(
        tabs.map((tab) =>
          h.button
            .key(tab.id)
            .class(current?.id === tab.id && "active")
            .attrs({ role: "tab", "aria-selected": String(current?.id === tab.id) })
            .on("click", () => (inspector.setTab(tab.id), undefined))
            .children(tab.label),
        ),
      ),
    h.div
      .key(`${id}:body`)
      .class("inspector-tab-body")
      .children(item === undefined ? null : Contained(h, { slot: PluginTabs, item, component: item.component, props: { plugin, kind } })),
  ];
};

interface PluginsInspectorProps {
  readonly inspector: Inspector;
  readonly filter: () => string;
  readonly setFilter: (value: string) => void;
}

/**
 * Every plugin of the host and of this web app in one table, filtered like
 * the trajectory (`is:failed kind:web`), and the selected one in detail:
 * why it is in its state, how it meets the others (what it adds, intercepts,
 * observes, calls, and serves, and who uses that), its settings, and its
 * recent faults. Names in the details select that plugin.
 */
export const PluginsInspector = view<PluginsInspectorProps>("PluginsInspector", (h, props, model) => {
  const { inspector } = props;
  // One row per plugin: a host half and a web half with one id are one plugin, with one row and one switch.
  const entries: KindedPlugin[] = pairHalves(inspector.services.host.list(), inspector.services.web.list());
  const matched = matchPlugins(entries, props.filter());
  /** The plugins as they are organized: each domain one row, which opens to its plugins; then those in no domain. */
  const groups = groupPlugins(matched);
  const domains = groups.filter((group) => group.domain !== "");
  const loose = groups.find((group) => group.domain === "")?.entries ?? [];
  // Domains start folded, and a filter shows the ones with a match open; either way a click folds or opens one. What is
  // open while filtering starts over with each filter, and the folded table comes back as it was when it is cleared.
  const opened = local<ReadonlySet<string>>(model, "opened", () => new Set());
  const shut = local<ReadonlySet<string>>(model, "shut", () => new Set());
  const filtering = () => props.filter().trim() !== "";
  const isOpen = (domain: string) => (filtering() ? !get(shut).has(domain) : get(opened).has(domain));
  const flip = (was: ReadonlySet<string>, domain: string) => {
    const next = new Set(was);
    if (next.has(domain)) next.delete(domain);
    else next.add(domain);
    return next;
  };
  const toggle = (domain: string) => (filtering() ? set(shut, (was) => flip(was, domain)) : set(opened, (was) => flip(was, domain)));
  /** The plugin rows that show, in order, for the keys that move the selection. */
  const shown = groups.flatMap((group) => (group.domain === "" || isOpen(group.domain) ? group.entries : []));
  /**
   * The table's one Tab stop, among the rows that show: the selected plugin's, else its domain's row while that is
   * folded, else the first; its arrow keys move in it.
   */
  const stop = (() => {
    const id = inspector.selected()?.id;
    const chosen = shown.find((entry) => entry.plugin.id === id);
    if (chosen !== undefined) return navKey(chosen);
    const folded = id === undefined ? undefined : domainOf(id);
    if (folded !== undefined && domains.some((group) => group.domain === folded)) return `domain:${folded}`;
    const domain = domains[0];
    if (domain !== undefined) return `domain:${domain.domain}`;
    const entry = loose[0];
    return entry === undefined ? undefined : navKey(entry);
  })();
  const selection = inspector.selected();
  const current = selection === undefined ? undefined : entries.find((entry) => entry.plugin.id === selection.id);
  const selected = current?.plugin.id;
  /** What the table's keys and the effects below read: this draw's rows, and how domains open. */
  const now = latest(model, "now", { shown, entries, isOpen, toggle, filtering });
  // The table's keys, its own listener: they move through every row that shows, a domain's too (which Enter or → opens),
  // and select a plugin's.
  const tableKeys = ref<HTMLElement>((table) => {
    const keydown = (event: KeyboardEvent) => {
      const next = focusStep(table, "[data-nav]", event.key, { from: table.querySelector('[data-nav][aria-selected="true"]') });
      if (next === undefined) return;
      event.preventDefault();
      const entry = now().shown.find((candidate) => navKey(candidate) === next.dataset.nav);
      if (entry !== undefined) inspector.select({ kind: entry.kind, id: entry.plugin.id });
    };
    table.addEventListener("keydown", keydown);
    return () => table.removeEventListener("keydown", keydown);
  });
  // What follows the filter and the selection, for as long as the inspector is drawn.
  const follow = ref<HTMLElement>((element) =>
    root((dispose) => {
      effect(on(props.filter, () => set(shut, new Set<string>()), { defer: true }));
      // The selected plugin's domain opens, so its row shows: a link to it, a reload, or the keys moving to it.
      // While filtering too, so it is still open once the filter is cleared.
      effect(
        on(inspector.selected, (selection) => {
          const domain = domainOf(selection?.id ?? "");
          if (domain === undefined) return;
          const { isOpen, toggle, filtering } = now();
          if (!isOpen(domain)) toggle(domain);
          if (filtering() && !get(opened).has(domain)) set(opened, (was) => new Set(was).add(domain));
        }),
      );
      // Keep the selected row in view as the selection moves by keys or links, and, in a narrow page, where the details
      // stood in the table's place, the row they were for when they close; the details open at their top.
      let waiting: (() => void) | undefined;
      effect(
        on(inspector.selected, (selection, previous) => {
          waiting?.();
          waiting = undefined;
          const split = element.querySelector<HTMLElement>(".inspector-split");
          const table = element.querySelector<HTMLElement>(".inspector-table");
          if (split === null || table === null) return;
          const narrow = getComputedStyle(split).getPropertyValue("--inspector-narrow").trim() === "1";
          if (selection !== undefined && narrow && selection.id !== previous?.id) split.scrollTop = 0;
          const shownFor = selection ?? (narrow ? previous : undefined);
          const entry = shownFor === undefined ? undefined : now().entries.find((candidate) => candidate.plugin.id === shownFor.id);
          if (entry === undefined) return;
          // Once drawn: its domain may open in this same change, and the table draws in a later task. It is given up when
          // the selection moves again, the table goes, or the row has not come in `SETTLE_MS`.
          const reveal = () => {
            const found = table.querySelector(`[data-key="${CSS.escape(navKey(entry))}"]`);
            found?.scrollIntoView({ block: "nearest" });
            return found !== null;
          };
          const observer = new MutationObserver(() => void (reveal() && stopWaiting()));
          observer.observe(table, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
          // A change that draws nothing new (the inspector's first draw, with the row there) is shown as it is.
          const cancel = inspector.after(SETTLE_MS, () => {
            reveal();
            stopWaiting();
          });
          const stopWaiting = () => {
            observer.disconnect();
            cancel();
            if (waiting === stopWaiting) waiting = undefined;
          };
          waiting = stopWaiting;
        }),
      );
      return () => {
        waiting?.();
        dispose();
      };
    }),
  );
  const problems = inspector.webPlugins.problems();
  return h.div
    .class("inspector")
    .onMount(follow)
    .children(
      inspector.webPlugins.safe
        ? h.p.class("callout callout-warn").children("Safe mode: your rows and web halves are ignored here. Open the app without ?safe to use them.")
        : null,
      problems.length > 0 ? h.div.class("callout callout-warn").children(h.ul.class("problems").children(problems.map((problem) => h.li(problem)))) : null,
      SearchField(h, {
        value: props.filter(),
        onInput: props.setFilter,
        placeholder: `Filter: ${PLUGIN_FILTERS.slice(0, 4).join(" ")} …`,
        label: "Filter plugins",
        children: h.span
          .class("muted small")
          .children(matched.length === entries.length ? `${entries.length} plugins` : `${matched.length} of ${entries.length}`),
      }),
      h.div.class("inspector-split", selected !== undefined && "has-selection").children(
        // Focusable for a click between rows, which the arrow keys then move from; Tab stops at a row (`stop`).
        h.div
          .class("inspector-table")
          .attrs({ role: "grid", "aria-label": "Plugins", tabindex: "-1" })
          .onMount(tableKeys)
          .children(
            h.div
              .key("head")
              .class("inspector-row inspector-head")
              .attr("role", "row")
              .children(
                h.span.attr("role", "columnheader").children("Plugin"),
                h.span.attr("role", "columnheader").children("Kind"),
                h.span.attr("role", "columnheader").children("State"),
                h.span.attrs({ role: "columnheader", class: "inspector-controls" }).children("On"),
              ),
            ...(matched.length === 0
              ? [h.p.key("empty").class("settings-empty").children(`No plugins match “${props.filter().trim()}”`)]
              : [
                  ...domains.map((group) =>
                    h.div
                      .key(`domain:${group.domain}`)
                      .attrs({ role: "rowgroup", "aria-label": group.domain })
                      .children(
                        DomainRow(h, {
                          key: group.domain,
                          props: { group, open: isOpen(group.domain), stop: stop === `domain:${group.domain}`, onToggle: () => toggle(group.domain) },
                        }),
                        ...(isOpen(group.domain) ? group.entries.flatMap((entry) => row(h, inspector, entry, stop === navKey(entry), true)) : []),
                      ),
                  ),
                  ...loose.flatMap((entry) => row(h, inspector, entry, stop === navKey(entry))),
                ]),
          ),
        h.aside
          .class("inspector-detail")
          .attr("aria-label", "Plugin details")
          .children(
            // A new selection starts fresh; a refresh of the selected plugin's status does not.
            selected === undefined ? summary(h, inspector, entries) : current === undefined ? null : detail(h, inspector, current),
          ),
      ),
    );
});
