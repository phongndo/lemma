import { AlertIcon, Dialog, HammerIcon, Picture, PlusIcon, SearchField, Toggle, iconView } from "@lemma/look";
import { SettingsGroups, SettingsSections } from "@lemma/settings";
import type { SettingsService } from "@lemma/settings";
import { get, local, set, view } from "@lemma/web";
import type { Accessor, Content, LiveH, SlotsService } from "@lemma/web";
import { dotted, filterItems, troubled } from "./items.ts";
import type { ServerItem } from "./items.ts";

/**
 * Settings › Integrations' section id, for `Settings.open`: its address is `/settings/integrations`, `item` opening a
 * server (`?item=github`) and `add` the form adding one.
 */
export const INTEGRATIONS = "integrations";

/** What the page draws a server's details and the form adding one with: `web.ts`'s. */
export interface PageParts {
  readonly items: Accessor<readonly ServerItem[]>;
  /** The servers' state has arrived; until then the list says it is loading them. */
  readonly loaded: Accessor<boolean>;
  /** What is wrong with the servers' file as a whole, shown above them. */
  readonly problem: Accessor<string | undefined>;
  /** One server's details, beside the list: `close` once it is removed. Drawn anew for each server opened. */
  readonly detail: (h: LiveH, props: { readonly id: string; readonly close: () => void }) => Content;
  /** The form adding one, which says when it `added` a server, opened then. */
  readonly add: (h: LiveH, props: { readonly added: (id: string) => void; readonly cancel: () => void }) => Content;
}

/** A server's mark: its icon (one for a dark theme besides), or a hammer. */
const Mark = (h: LiveH, props: { readonly icon?: string | undefined; readonly iconDark?: string | undefined }) =>
  h.span
    .class("integration-icon")
    .attr("aria-hidden", "true")
    .children(Picture(h, { src: props.icon, dark: props.iconDark, fallback: HammerIcon(h) }));

/** A server's row, on the settings' row grid: its icon, name, version, status in words (a dot only for trouble), and its switch. */
const Row = view<{ readonly item: ServerItem; readonly selected: boolean; readonly open: () => void }>("IntegrationRow", (h, props) =>
  h.div.class("setting-row setting-row-pick integration-row", props.selected && "selected", props.item.status.tone === "off" && "off").children(
    h.button
      .class("integration-row-main")
      .attrs({ type: "button", "aria-current": props.selected ? "true" : undefined })
      .on("click", () => (props.open(), undefined))
      .children(
        h.span.class("setting-lead").children(Mark(h, { icon: props.item.icon, iconDark: props.item.iconDark })),
        h.span.class("setting-text").children(
          h.span
            .class("setting-title integration-row-title tw:truncate")
            .children(props.item.title, props.item.version ? h.code.class("integration-version").children(`v${props.item.version}`) : null),
          h.span
            .class("setting-desc integration-row-status tw:truncate")
            .attr("data-tone", props.item.status.tone)
            .children(dotted(props.item.status.tone) ? h.span.class("integration-dot").attr("aria-hidden", "true") : null, props.item.status.text),
        ),
      ),
    Toggle(h, { label: `${props.item.title} on`, checked: props.item.enabled, onChange: (on) => props.item.setEnabled(on) }),
  ),
);

/** The servers in a list, filtered as you type, beside the open one's details; the form adding one in a dialog. */
const makeIntegrationsPage = (parts: PageParts, settings: SettingsService) => {
  const open = (item: string) => settings.setParams({ item, add: undefined });
  const close = () => settings.setParams({ item: undefined });
  const closeAdd = () => settings.setParams({ add: undefined });
  return view("IntegrationsPage", (h, _props, model) => {
    const query = local(model, "query", "");
    const shown = filterItems(parts.items(), get(query));
    const params = settings.params();
    const id = params["item"];
    const openItem = id === undefined ? undefined : parts.items().find((item) => item.id === id);
    const problem = parts.problem();
    return h.div.class("integrations").children(
      h.aside
        .class("integrations-list")
        .attr("aria-label", "Integrations")
        .children(
          h.div
            .class("integrations-list-head")
            .children(SearchField(h, { value: get(query), onInput: (value) => set(query, value), placeholder: "Filter", label: "Filter integrations" })),
          h.div
            .class("integrations-groups")
            .children(
              h.section
                .class("integrations-group")
                .children(
                  h.h2.class("settings-group-title integrations-group-title").children(h.span("MCP servers")),
                  problem ? h.div.class("callout callout-warn integrations-problem").children(AlertIcon(h), h.span(problem)) : null,
                  ...(parts.loaded()
                    ? [
                        ...shown.map((item) => Row(h, { key: item.id, props: { item, selected: params["item"] === item.id, open: () => open(item.id) } })),
                        shown.length === 0 ? h.p.class("muted small integrations-note").children(get(query).trim() === "" ? "None yet." : "None match.") : null,
                      ]
                    : [h.p.class("muted small integrations-note").children("Loading…")]),
                ),
            ),
        ),
      h.main
        .class("integrations-detail")
        .children(
          openItem === undefined
            ? h.p
                .class("settings-empty")
                .children(
                  parts.loaded() && parts.items().length === 0
                    ? "None yet: add one to give agents more to work with."
                    : "Pick one to see its state, how it is reached, and what it offers.",
                )
            : parts.detail(h, { id: openItem.id, close }),
        ),
      params["add"] === undefined
        ? null
        : Dialog(h, {
            label: "Add an MCP server",
            onClose: closeAdd,
            class: "integrations-add",
            // In an element of its own: the dialog places its children as one.
            children: h.div
              .class("integrations-add-body")
              .children(h.div.class("integrations-add-form-head").children(h.h2("Add an MCP server")), parts.add(h, { added: open, cancel: closeAdd })),
          }),
    );
  });
};

/**
 * Settings › Integrations: the MCP servers in one list, filtered as you type, beside the open one's details, with the
 * form adding one; a search of the settings finds each server too.
 */
export function addIntegrationsPage(slots: SlotsService, settings: SettingsService, parts: PageParts): void {
  slots.add(SettingsSections, {
    id: INTEGRATIONS,
    order: 30,
    title: "Integrations",
    icon: iconView("plug"),
    description: "The MCP servers that give agents tools.",
    actions: view("IntegrationsActions", (h) =>
      h.button
        .attr("type", "button")
        .class("button small")
        .on("click", () => (settings.setParams({ add: "server" }), undefined))
        .children(PlusIcon(h), " Add an integration"),
    ),
    badge: () => {
      const count = troubled(parts.items());
      return count === 0 ? undefined : String(count);
    },
    body: makeIntegrationsPage(parts, settings),
  });
  // A search of the settings finds each server, which opens it here.
  slots.add(SettingsGroups, {
    id: `${INTEGRATIONS}.items`,
    section: INTEGRATIONS,
    title: "Integrations",
    entries: () =>
      parts.items().map((item) => ({
        text: `integration mcp server ${item.title} ${item.status.text} ${item.keywords}`,
        view: view("IntegrationResult", (h) =>
          h.button
            .attr("type", "button")
            .class("integration-result")
            .on("click", () => (settings.open(INTEGRATIONS, { item: item.id }), undefined))
            .children(
              h.span.class("integration-icon").attr("aria-hidden", "true").children(HammerIcon(h)),
              h.span(item.title),
              h.span.class("muted small").children(`MCP servers · ${item.status.text}`),
            ),
        ),
      })),
  });
}
