import { effect, get, local, memo, on, onCleanup, owned, set, view, watch } from "@lemma/web";
import type { Accessor, Content, LiveH } from "@lemma/web";
import { createLoads, loaded, settled } from "@lemma/web/ops";
import { errorMessage, KERNEL_LABEL, kernelOf, pluginWiring, RUNTIME_LABEL, tablesOf } from "@lemma/contracts";
import type { InspectorInfo, KernelKind as Kind, PluginStatus, Table } from "@lemma/contracts";
import { Chips, DevtoolsPanels, FilterField, PLUGIN_PANEL, SelectableTable, TRACE_PANEL } from "@lemma/devtools/web";
import { SectionIds, SettingsRoute } from "@lemma/settings";
import { INSPECTORS_PANEL, kernelFor, slotViews } from "./kernel.ts";
import type { Deps, InspectorsListed, SlotView } from "./kernel.ts";
import { all, Details, Section } from "./parts.ts";
import type { Node, Nodes } from "./parts.ts";

/*
 * The kernel's panels' views (see `kernelPanels`), loaded the first time the devtools draw one of their own panels.
 */

/** A kernel's name as a chip shows it: "Web app", "Host". */
const kindLabel = (kind: Kind) => `${KERNEL_LABEL[kind].charAt(0).toUpperCase()}${KERNEL_LABEL[kind].slice(1)}`;

const stateClass = (state: string, enabled = true) =>
  !enabled || state === "disabled" ? "dt-muted" : state === "active" ? "dt-ok" : state === "failed" ? "dt-err" : "dt-warn";
const stateLabel = (plugin: PluginStatus) => (plugin.enabled ? plugin.state : "off");

/** An item's place, as the slot's items table and a plugin's contributions show it. */
const placeOf = (item: { readonly phase?: string; readonly order: number }) => `${item.phase === undefined ? "" : `${item.phase} · `}${item.order}`;

/**
 * How a web half names a slot no contract exports: by declaring it as its own declaration does (a part with
 * `api.definePart`), so whichever of the two runs first declares it the same way, and the other finds it.
 */
const declaration = (view: SlotView): string => {
  if (view.name.startsWith("part.")) return `api.definePart(${JSON.stringify(view.name.slice("part.".length))})`;
  const firstWins = view.shows === "first" && view.defaultPhase === "replace" && JSON.stringify(view.phases) === JSON.stringify(["replace", "default"]);
  const options = [
    ...(view.shows === "first" ? [`shows: "first"`] : []),
    ...(view.phases === undefined || firstWins ? [] : [`phases: ${JSON.stringify(view.phases)}`, `defaultPhase: ${JSON.stringify(view.defaultPhase)}`]),
  ];
  return `defineSlot(${JSON.stringify(view.name)}${options.length === 0 ? "" : `, { ${options.join(", ")} }`})`;
};

const snippet = (view: SlotView): string => {
  const target = view.contract !== undefined ? view.contract.name : declaration(view);
  // A web half takes the contracts from its api (no build step resolves an import); the name says which contract.
  const from = view.contract === undefined ? "" : `const { ${view.contract.name} } = api.contracts; // ${view.contract.from}\n`;
  const { phases, defaultPhase } = view;
  const rank = (phase: string | undefined) => phases?.indexOf(phase ?? defaultPhase!) ?? 0;
  const inPhases = phases === undefined ? "" : ` Phases: ${phases.join(", ")} (an item naming none goes in "${defaultPhase}").`;
  if (view.shows === "first") {
    const shown = view.items[0];
    // An item in the default phase already comes before one in a later phase; within a phase, a lower order comes first.
    const place =
      shown === undefined || rank(undefined) < rank(shown.phase)
        ? ""
        : `${shown.phase === undefined || shown.phase === defaultPhase ? "" : `phase: ${JSON.stringify(shown.phase)}, `}order: ${shown.order - 1}, `;
    return `${from}// One item shows: the first.${inPhases} This replaces "${shown?.id ?? "it"}".\nslots.add(${target}, { id: "my-plugin.${view.name}", ${place}component: Mine });`;
  }
  return `${from}// Every item shows, in order: ${phases === undefined ? "" : "by phase, then "}lower order first, then by plugin id.${inPhases}\nslots.add(${target}, { id: "my-plugin.thing", order: 0, ... });`;
};

/** A plugin's name: opens it in the Plugins panel, wherever it appears. */
const PluginName = (h: LiveH, deps: Deps, kind: Kind, id: string): Node =>
  h.button
    .class("dt-link dt-code")
    .on("click", () => (deps.devtools.show(PLUGIN_PANEL, `${kind}:${id}`), undefined))
    .children(id);

const Names = (h: LiveH, deps: Deps, kind: Kind, ids: readonly string[], none?: string): Content =>
  ids.length > 0 ? ids.flatMap((id, index) => [index > 0 ? ", " : "", PluginName(h, deps, kind, id)]) : h.span.class("dt-muted").children(none ?? "nothing");

const KINDS = (["web", "host"] as const).map((kind) => ({ id: kind, label: kindLabel(kind) }));

const Tables = (h: LiveH, tables: readonly Table[]): Nodes =>
  tables.map((table) =>
    Section(h, {
      title: table.title ?? "Rows",
      aside: `${table.rows.length}`,
      children:
        table.rows.length > 0
          ? h.table
              .class("dt-table")
              .children(
                h.thead(h.tr(table.columns.map((column) => h.th(column)))),
                h.tbody(table.rows.map((row) => h.tr.attr("data-row", "").children(row.map((value) => h.td.class("dt-code").children(value))))),
              )
          : h.p.class("dt-muted").children("None."),
    }),
  );

/** Selects what `devtools.show(panel, subject)` asks for, whenever it does, for as long as the panel's instance is drawn. */
const followSubject = (model: Parameters<typeof owned>[0], deps: Deps, panel: string, apply: (subject: string) => void) =>
  owned(model, "subject", () =>
    watch(
      () => deps.devtools.subject(panel),
      (subject) => {
        if (subject !== undefined) apply(subject);
      },
    ),
  );

/** One row of a details table: `data-row` cells. */
const row = (h: LiveH, ...cells: readonly unknown[]): Node => h.tr.attr("data-row", "").children(all(...cells));

/**
 * Everything one plugin does, and what depends on it: its state and why, the
 * capabilities it provides (and who uses them) and requires (and who provides
 * them), its place in each hook's chain, the events it observes, what it
 * contributes (in the web app: each slot item; on the host: its inspectors),
 * its settings, and its recent faults.
 */
const PluginView = (
  h: LiveH,
  props: {
    readonly deps: Deps;
    readonly kind: Kind;
    readonly plugin: PluginStatus;
    readonly plugins: readonly PluginStatus[];
    readonly inspectors: readonly InspectorInfo[];
  },
): Node => {
  const { deps, kind, plugin } = props;
  const wiring = pluginWiring(props.plugins, plugin, deps.runtime[kind]());
  const items =
    kind === "web"
      ? slotViews(deps).flatMap((view) => view.items.filter((item) => item.plugin === plugin.id).map((item) => ({ slot: view.name, ...item })))
      : [];
  const own = props.inspectors.filter((inspector) => inspector.source === plugin.id);
  const fault = plugin.fault;
  const contributes = plugin.contributes ?? [];
  const configFields = plugin.configFields ?? [];
  const faults = plugin.faults ?? [];
  return Details(h, {
    label: "Plugin details",
    title: [
      h.strong.class("dt-code").children(plugin.id),
      h.span.class("dt-muted").children(plugin.version ?? ""),
      h.span.class(stateClass(plugin.state, plugin.enabled)).children(stateLabel(plugin)),
      // Its spans, while a plugin shows the trace (`devtools.trace`).
      deps.slots.get(DevtoolsPanels, TRACE_PANEL) === undefined
        ? null
        : h.button
            .key("spans")
            .class("dt-link devtools-end")
            .on("click", () => (deps.devtools.show(TRACE_PANEL, `trace:${kind === "web" ? "page" : "host"} plugin:${plugin.id}`), undefined))
            .children("Spans"),
      h.a
        .key("page")
        .class("devtools-end")
        .attr("href", deps.router.href(SettingsRoute, { section: SectionIds.plugins }, { plugin: plugin.id, kind }))
        .children("Plugins page"),
    ],
    children: [
      fault === undefined
        ? null
        : h.div
            .key("fault")
            .class("dt-banner dt-err")
            .children(`${fault.phase}${fault.operation === undefined ? "" : ` (${fault.operation})`}: ${fault.message}`),
      h.dl
        .key("facts")
        .class("dt-facts")
        .children(
          all(
            h.dt("Source"),
            h.dd(`${plugin.source}${plugin.shadows ? ", shadowing the bundled one" : ""}`),
            plugin.haltedBy ? [h.dt.key("halted").children("Halted by"), h.dd.key("halted-by").children(PluginName(h, deps, kind, plugin.haltedBy))] : null,
            plugin.locked ? [h.dt.key("locked").children("Kept on"), h.dd.key("locked-why").children(plugin.locked)] : null,
          ),
        ),
      Section(h, {
        title: "Provides",
        aside: "replacing it restarts what requires it",
        children:
          wiring.serves.length > 0
            ? h.table
                .class("dt-table")
                .children(
                  h.tbody(
                    wiring.serves.map((serve) =>
                      row(h, h.td.class("dt-code").children(serve.key), h.td.class("dt-wrap").children(all("used by ", Names(h, deps, kind, serve.users)))),
                    ),
                  ),
                )
            : h.p.class("dt-muted").children("Nothing."),
      }),
      Section(h, {
        title: "Requires",
        children:
          wiring.calls.length > 0
            ? h.table
                .class("dt-table")
                .children(
                  h.tbody(
                    wiring.calls.map((call) =>
                      row(
                        h,
                        h.td.class("dt-code").children(call.key),
                        h.td
                          .class("dt-wrap")
                          .children(
                            call.providers.length > 0
                              ? call.providers.map((provider) =>
                                  h.span(
                                    PluginName(h, deps, kind, provider.id),
                                    " ",
                                    h.span.class(stateClass(provider.state, provider.enabled)).children(stateLabel(provider)),
                                    " ",
                                  ),
                                )
                              : call.runtime
                                ? h.span.class("dt-muted").children(RUNTIME_LABEL[kind])
                                : h.span.class("dt-err").children("nothing provides it"),
                          ),
                      ),
                    ),
                  ),
                )
            : h.p.class("dt-muted").children("Nothing."),
      }),
      wiring.hooks.length > 0
        ? Section(h, {
            title: "Hooks",
            aside: "its place in each chain",
            children: h.table
              .class("dt-table")
              .children(
                h.tbody(
                  wiring.hooks.map((hook) =>
                    row(
                      h,
                      h.td.class("dt-code").children(hook.name),
                      h.td.class("dt-num dt-muted").children(`${hook.phase === undefined ? "" : `${hook.phase} · `}order ${hook.order}`),
                      h.td.class("dt-muted").children(`${hook.position} of ${hook.of}`),
                    ),
                  ),
                ),
              ),
          })
        : null,
      wiring.observes.length > 0 ? Section(h, { title: "Observes", children: h.p.class("dt-code").children(wiring.observes.join(", ")) }) : null,
      (kind === "web" ? items.length > 0 : contributes.length > 0)
        ? Section(h, {
            title: "Contributes",
            aside: kind === "web" ? "each slot item it added" : "items in other plugins' registries",
            children: h.table
              .class("dt-table")
              .children(
                h.tbody(
                  kind === "web"
                    ? items.map((item) =>
                        row(
                          h,
                          h.td.class("dt-code").children(item.slot),
                          h.td.class("dt-code").children(item.id),
                          h.td.class("dt-num dt-muted").children(placeOf(item)),
                        ),
                      )
                    : contributes.map((registry) =>
                        row(
                          h,
                          h.td.class("dt-code").children(registry.name),
                          h.td.class("dt-num").children(String(registry.items)),
                          h.td.class("dt-code dt-muted dt-wrap").children((registry.keys ?? []).join(", ")),
                        ),
                      ),
                ),
              ),
          })
        : null,
      own.length > 0
        ? Section(h, {
            title: "Inspectors",
            aside: "what it lets you look into",
            children: own.map((inspector) =>
              h.div(
                h.button
                  .class("dt-link")
                  .on("click", () => (deps.devtools.show(INSPECTORS_PANEL, inspector.id), undefined))
                  .children(inspector.title),
                " ",
                h.span.class("dt-muted").children(inspector.description ?? ""),
              ),
            ),
          })
        : null,
      configFields.length > 0
        ? Section(h, {
            title: "Settings",
            children: h.table.class("dt-table").children(
              h.tbody(
                configFields.map((field) => {
                  const value = plugin.config?.values[field.key];
                  return row(
                    h,
                    h.td.class("dt-code").children(field.key),
                    h.td
                      .class("dt-code")
                      .children(
                        field.secret ? (plugin.config?.secretsSet.includes(field.key) ? "set" : "unset") : (JSON.stringify(value ?? field.default) ?? ""),
                        value === undefined && field.default !== undefined ? h.span.class("dt-muted").children(" (default)") : "",
                      ),
                  );
                }),
              ),
            ),
          })
        : null,
      faults.length > 0
        ? Section(h, {
            title: "Faults",
            aside: `${faults.length} recent`,
            children: h.table
              .class("dt-table")
              .children(
                h.tbody(
                  faults.map((each) =>
                    row(
                      h,
                      h.td.class("dt-muted dt-code").children(new Date(each.at).toLocaleTimeString([], { hour12: false })),
                      h.td.class("dt-code").children(each.phase),
                      h.td.class("dt-err").children(each.message),
                    ),
                  ),
                ),
              ),
          })
        : null,
    ],
  });
};

const STATES = [
  { id: "all", label: "All", test: () => true },
  { id: "running", label: "Running", test: (plugin: PluginStatus) => plugin.state === "active" },
  { id: "failed", label: "Failed", test: (plugin: PluginStatus) => plugin.state === "failed" || plugin.haltedBy !== undefined },
  { id: "off", label: "Off", test: (plugin: PluginStatus) => !plugin.enabled },
] as const;

export const PluginsPanel = view<{ readonly deps: Deps; readonly inspectors: Accessor<readonly InspectorInfo[]> }>("PluginsPanel", (h, props, model) => {
  const { deps } = props;
  const kind = local<Kind>(model, "kind", "web");
  const state = local<(typeof STATES)[number]["id"]>(model, "state", "all");
  const filter = local(model, "filter", "");
  const selected = local<string | undefined>(model, "selected", undefined);
  followSubject(model, deps, PLUGIN_PANEL, (subject) => {
    const [which, ...rest] = subject.split(":");
    set(kind, which === "host" ? "host" : "web");
    set(filter, "");
    set(state, "all");
    set(selected, rest.join(":"));
  });
  const shownKind = get(kind);
  const plugins = deps.lists[shownKind]();
  const kernel = kernelFor(deps, shownKind);
  const words = get(filter).trim().toLowerCase();
  const test = STATES.find((option) => option.id === get(state))!.test;
  const shown = plugins.filter(
    (plugin) => test(plugin) && (words === "" || `${plugin.id} ${plugin.provides.join(" ")} ${plugin.requires.join(" ")}`.toLowerCase().includes(words)),
  );
  const current = plugins.find((plugin) => plugin.id === get(selected)) ?? shown[0];
  return h.div.class("dt-scope").children(
    h.div
      .class("dt-toolbar")
      .attrs({ role: "toolbar", "aria-label": "Plugins toolbar" })
      .children(
        all(
          FilterField(h, {
            props: { label: "Filter plugins", placeholder: "Filter plugins, capabilities", value: get(filter), onInput: (value) => set(filter, value) },
          }),
          h.span.class("dt-sep"),
          Chips(h, { props: { options: KINDS, value: shownKind, onChange: (value) => set(kind, value) } }),
          h.span.class("dt-sep"),
          Chips(h, { props: { options: STATES, value: get(state), onChange: (value) => set(state, value) } }),
        ),
      ),
    h.div.class("dt-split").children(
      h.div
        .class("dt-main")
        .attr("tabindex", "-1")
        .children(
          SelectableTable(h, {
            props: {
              label: "Plugins",
              columns: [
                { title: "Plugin" },
                { title: "State", class: "devtools-plugins-state" },
                { title: "Source", class: "devtools-plugins-source" },
                { title: "Provides" },
                { title: "Requires", class: "devtools-plugins-requires dt-num" },
                { title: "Faults", class: "devtools-plugins-faults dt-num" },
              ],
              rows: shown,
              key: (plugin) => plugin.id,
              selected: current?.id,
              onSelect: (key) => set(selected, key),
              empty: "No plugin matches",
              children: (h, plugin) => [
                h.td.class("dt-code").children(plugin.id),
                h.td.class(stateClass(plugin.state, plugin.enabled)).children(stateLabel(plugin)),
                h.td.class("dt-muted").children(plugin.source),
                h.td.class("dt-code dt-muted").children(plugin.provides.join(", ")),
                h.td.class("dt-num").children(String(plugin.requires.length)),
                h.td.class(`dt-num ${(plugin.faults ?? []).length > 0 ? "dt-err" : "dt-muted"}`).children(String((plugin.faults ?? []).length)),
              ],
            },
          }),
        ),
      current === undefined ? null : PluginView(h, { deps, kind: shownKind, plugin: current, plugins, inspectors: props.inspectors() }),
    ),
    h.div
      .class("dt-status")
      .attr("role", "status")
      .children(
        h.span(`${shown.length} / ${plugins.length} plugins`),
        h.span(`${plugins.filter((plugin) => plugin.state === "active").length} running`),
        h.span(`${plugins.filter((plugin) => plugin.state === "failed").length} failed`),
        h.span(`${plugins.filter((plugin) => !plugin.enabled).length} off`),
        h.span(
          `${kernel.capabilities.filter((capability) => capability.providers.length === 0 && !capability.runtime).length} capabilities without a provider`,
        ),
      ),
  );
});

const WHATS = [
  { id: "hooks", label: "Hooks" },
  { id: "events", label: "Events" },
] as const;

/** Each hook's chain in run order, or each event's observers. */
export const HooksPanel = view<{ readonly deps: Deps }>("HooksPanel", (h, props, model) => {
  const { deps } = props;
  const kind = local<Kind>(model, "kind", "host");
  const what = local<"hooks" | "events">(model, "what", "hooks");
  const selected = local<string | undefined>(model, "selected", undefined);
  const shownKind = get(kind);
  const hooks = get(what) === "hooks";
  const kernel = kernelFor(deps, shownKind);
  const rows: readonly { name: string; plugins: readonly string[]; orders: readonly string[] | undefined }[] = hooks
    ? kernel.hooks.map((hook) => ({
        name: hook.name,
        plugins: hook.handlers.map((handler) => handler.plugin),
        orders: hook.handlers.map((handler) => `${handler.phase === undefined ? "" : `${handler.phase} · `}order ${handler.order}`),
      }))
    : kernel.events.map((event) => ({ name: event.name, plugins: event.observers, orders: undefined }));
  const current = rows.find((row) => row.name === get(selected)) ?? rows[0];
  return h.div.class("dt-scope").children(
    h.div
      .class("dt-toolbar")
      .attrs({ role: "toolbar", "aria-label": "Hooks toolbar" })
      .children(
        all(
          Chips(h, { props: { options: KINDS, value: shownKind, onChange: (value) => set(kind, value) } }),
          h.span.class("dt-sep"),
          Chips(h, { props: { options: WHATS, value: get(what), onChange: (value) => set(what, value) } }),
        ),
      ),
    h.div.class("dt-split").children(
      h.div
        .class("dt-main")
        .attr("tabindex", "-1")
        .children(
          SelectableTable(h, {
            props: {
              label: hooks ? "Hooks" : "Events",
              columns: [
                { title: hooks ? "Hook" : "Event" },
                { title: hooks ? "Handlers" : "Observers", class: "devtools-hooks-count dt-num" },
                { title: hooks ? "Runs" : "Observed by" },
              ],
              rows,
              key: (row) => row.name,
              selected: current?.name,
              onSelect: (key) => set(selected, key),
              empty: hooks ? "No plugin intercepts a hook." : "No plugin observes an event.",
              children: (h, row) => [
                h.td.class("dt-code").children(row.name),
                h.td.class("dt-num").children(String(row.plugins.length)),
                h.td.class("dt-muted").children(row.plugins.join(hooks ? " → " : ", ")),
              ],
            },
          }),
        ),
      current === undefined
        ? null
        : Details(h, {
            label: "Hook details",
            title: h.strong.class("dt-code").children(current.name),
            children: Section(h, {
              title: current.orders === undefined ? "Observers" : "Chain",
              aside: current.orders === undefined ? "each hears every event" : "by phase, then lowest order first",
              children: h.table
                .class("dt-table")
                .children(
                  h.tbody(
                    current.plugins.map((id, index) =>
                      row(
                        h,
                        h.td.class("dt-num dt-muted devtools-chain-place").children(String(index + 1)),
                        h.td(PluginName(h, deps, shownKind, id)),
                        current.orders === undefined ? null : h.td.class("dt-muted").children(current.orders[index]),
                      ),
                    ),
                  ),
                ),
            }),
          }),
    ),
    h.div
      .class("dt-status")
      .attr("role", "status")
      .children(h.span(`${kernel.hooks.length} hooks`), h.span(`${kernel.events.length} observed events`)),
  );
});

/** Every registry: the web app's slots (live, with how to add to them), or the host's registries. */
export const RegistriesPanel = view<{ readonly deps: Deps }>("RegistriesPanel", (h, props, model) => {
  const { deps } = props;
  const kind = local<Kind>(model, "kind", "web");
  const filter = local(model, "filter", "");
  const selected = local<string | undefined>(model, "selected", undefined);
  const shownKind = get(kind);
  const web = slotViews(deps);
  const host = kernelOf(deps.lists.host(), deps.runtime.host()).registries;
  const everyRow =
    shownKind === "web"
      ? web.map((view) => ({ name: view.name, items: view.items.length, plugins: [...new Set(view.items.map((item) => item.plugin))] }))
      : host.map((registry) => ({ name: registry.name, items: registry.items, plugins: registry.contributors.map((contributor) => contributor.plugin) }));
  const words = get(filter).trim().toLowerCase();
  const rows = words === "" ? everyRow : everyRow.filter((row) => `${row.name} ${row.plugins.join(" ")}`.toLowerCase().includes(words));
  const current = rows.find((row) => row.name === get(selected)) ?? rows[0];
  const slot = current === undefined || shownKind !== "web" ? undefined : web.find((view) => view.name === current.name);
  return h.div.class("dt-scope").children(
    h.div
      .class("dt-toolbar")
      .attrs({ role: "toolbar", "aria-label": "Registries toolbar" })
      .children(
        all(
          FilterField(h, {
            props: { label: "Filter registries", placeholder: "Filter registries, plugins", value: get(filter), onInput: (value) => set(filter, value) },
          }),
          h.span.class("dt-sep"),
          Chips(h, { props: { options: KINDS, value: shownKind, onChange: (value) => set(kind, value) } }),
        ),
      ),
    h.div.class("dt-split").children(
      h.div
        .class("dt-main")
        .attr("tabindex", "-1")
        .children(
          SelectableTable(h, {
            props: {
              label: "Registries",
              columns: [
                { title: shownKind === "web" ? "Slot" : "Registry" },
                { title: "Items", class: "devtools-registries-items dt-num" },
                { title: "Plugins" },
              ],
              rows,
              key: (row) => row.name,
              selected: current?.name,
              onSelect: (key) => set(selected, key),
              empty: "None matches",
              children: (h, row) => [
                h.td.class("dt-code").children(row.name),
                h.td.class("dt-num").children(String(row.items)),
                h.td.class("dt-muted").children(row.plugins.join(", ")),
              ],
            },
          }),
        ),
      current === undefined
        ? null
        : slot === undefined
          ? Details(h, {
              label: "Registry details",
              title: h.strong.class("dt-code").children(current.name),
              children: Section(h, {
                title: "Contributors",
                children: h.table
                  .class("dt-table")
                  .attr("aria-label", "Registry items")
                  .children(
                    h.tbody(
                      (host.find((registry) => registry.name === current.name)?.contributors ?? []).map((contributor) =>
                        row(
                          h,
                          h.td(PluginName(h, deps, "host", contributor.plugin)),
                          h.td.class("dt-num").children(String(contributor.items)),
                          h.td.class("dt-code dt-muted dt-wrap").children(contributor.keys.join(", ")),
                        ),
                      ),
                    ),
                  ),
              }),
            })
          : Details(h, {
              label: "Registry details",
              title: [
                h.strong.class("dt-code").children(slot.name),
                slot.contract === undefined ? null : h.span.class("dt-muted").children(`${slot.contract.name} from ${slot.contract.from}`),
              ],
              children: [
                h.dl
                  .class("dt-facts")
                  .children(
                    all(
                      h.dt("Shows"),
                      h.dd(slot.shows === "first" ? "the first item; the rest are replaced" : "every item, in order"),
                      slot.phases === undefined
                        ? null
                        : [
                            h.dt.key("phases").children("Phases"),
                            h.dd.key("phases-are").children(`${slot.phases.join(", ")}; an item naming none goes in ${slot.defaultPhase}`),
                          ],
                    ),
                  ),
                Section(h, {
                  title: "Items",
                  aside: slot.phases === undefined ? "by order, then plugin" : "by phase, then order, then plugin",
                  children:
                    slot.items.length > 0
                      ? h.table
                          .class("dt-table")
                          .attr("aria-label", "Registry items")
                          .children(
                            h.tbody(
                              slot.items.map((item, index) =>
                                row(
                                  h,
                                  h.td.class("dt-num dt-muted devtools-registry-place").children(placeOf(item)),
                                  h.td.class("dt-code").children(item.id),
                                  h.td(PluginName(h, deps, "web", item.plugin)),
                                  slot.shows === "first" ? h.td.class("dt-muted").children(index === 0 ? "shown" : "replaced") : null,
                                ),
                              ),
                            ),
                          )
                      : h.p.class("dt-muted").children("Empty: nothing adds to it now."),
                }),
                Section(h, { title: "Add here", children: h.pre.class("dt-pre").children(snippet(slot)) }),
              ],
            }),
    ),
    h.div
      .class("dt-status")
      .attr("role", "status")
      .children(h.span(`${rows.length} ${shownKind === "web" ? "slots" : "registries"}`), h.span(`${rows.reduce((sum, row) => sum + row.items, 0)} items`)),
  );
});

/** How often an open inspector is read again (ms): what it shows changes as the host runs. */
const INSPECT_EVERY = 2000;

/** What host plugins let you look into: each inspector's snapshot, as tables when it has their shape. */
export const InspectorsPanel = view<{ readonly deps: Deps; readonly listed: Accessor<InspectorsListed> }>("InspectorsPanel", (h, props, model) => {
  const { deps } = props;
  const selected = local<string | undefined>(model, "selected", undefined);
  followSubject(model, deps, INSPECTORS_PANEL, (subject) => set(selected, subject));
  // The list as the last read that ended found it: none while it fails.
  const listOf = () => loaded(props.listed()) ?? [];
  const currentOf = () => listOf().find((inspector) => inspector.id === get(selected)) ?? listOf()[0];
  // The shown inspector's snapshot: read when it changes and every few seconds. Each is filed under its inspector, so
  // one never shows under another's title, and how an inspector's last read ended shows while the next is on its way.
  const reading = owned(model, "snapshot", () => {
    const snapshots = createLoads<string, unknown>();
    const id = memo(() => currentOf()?.id);
    const read = async () => {
      const asked = id();
      if (asked !== undefined) await snapshots.load(asked, () => deps.client.inspect(asked)).catch(() => {});
    };
    effect(on(id, () => void read()));
    onCleanup(deps.plugin.every(INSPECT_EVERY, () => read(), { name: "refresh inspectors" }));
    return { snapshots, refresh: deps.plugin.action("refresh inspectors", () => read()) };
  });
  const listing = settled(props.listed());
  const inspectors = listOf();
  const current = currentOf();
  const read = current === undefined ? undefined : settled(reading.snapshots.of(current.id));
  const tables = read?._tag === "Loaded" ? tablesOf(read.value) : undefined;
  return h.div.class("dt-scope").children(
    h.div
      .class("dt-toolbar")
      .attrs({ role: "toolbar", "aria-label": "Inspectors toolbar" })
      .children(
        h.button
          .class("dt-chip")
          .on("click", () => (reading.refresh(), undefined))
          .children("Refresh"),
        h.span.class("dt-sep"),
        h.span.class("dt-muted").children(`Host plugins add these to the Inspectors registry; open ones refresh every ${INSPECT_EVERY / 1000}s.`),
      ),
    h.div.class("dt-split").children(
      h.div
        .class("dt-main devtools-inspectors-list")
        .attr("tabindex", "-1")
        .children(
          SelectableTable(h, {
            props: {
              label: "Inspectors",
              columns: [{ title: "Inspector" }, { title: "Plugin" }],
              rows: inspectors,
              key: (inspector) => inspector.id,
              selected: current?.id,
              onSelect: (key) => set(selected, key),
              empty:
                listing === undefined
                  ? "Listing the inspectors…"
                  : listing._tag === "Failed"
                    ? h.span.class("dt-err").children(`Listing them failed: ${errorMessage(listing.error)}`)
                    : "No running host plugin adds one",
              children: (h, inspector) => [h.td(inspector.title), h.td(PluginName(h, deps, "host", inspector.source))],
            },
          }),
        ),
      current === undefined
        ? null
        : h.section
            .class("dt-details devtools-inspector-snapshot")
            .attr("aria-label", "Inspector snapshot")
            .children(
              h.div
                .class("dt-details-title")
                .children(
                  h.strong(current.title),
                  h.span.class("dt-muted dt-code").children(current.id),
                  h.span.class("dt-muted").children(current.description ?? ""),
                ),
              h.div
                .class("dt-side-body")
                .children(
                  read === undefined
                    ? h.p.class("dt-muted").children("Reading…")
                    : read._tag === "Failed"
                      ? h.p.class("dt-err").children(`It failed: ${errorMessage(read.error)}`)
                      : tables === undefined
                        ? h.pre.class("dt-pre").children(JSON.stringify(read.value, undefined, 2))
                        : Tables(h, tables),
                ),
            ),
    ),
    h.div
      .class("dt-status")
      .attr("role", "status")
      .children(h.span(`${inspectors.length} inspectors`)),
  );
});
