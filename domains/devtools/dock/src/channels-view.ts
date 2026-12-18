import { get, local, set, view } from "@lemma/web";
import type { Accessor } from "@lemma/web";
import { loaded, settled } from "@lemma/web/ops";
import { errorMessage } from "@lemma/contracts";
import type { ChannelsListed } from "./channels.ts";
import { FilterField, PLUGIN_PANEL, SelectableTable } from "@lemma/devtools/web";
import type { DevtoolsService } from "@lemma/devtools/web";
import { Details } from "./parts.ts";

/* The Channels panel's view (see `channelsPanel`), loaded the first time the devtools draw one of their own panels. */

/**
 * What host plugins serve (`Channels`): each call and stream, and the plugin
 * whose channel answers for its id. Every domain is reached through these,
 * the web app's own calls included. A channel selected opens its details.
 * A list that failed says so.
 */
export const ChannelsView = view<{ readonly devtools: DevtoolsService; readonly listed: Accessor<ChannelsListed> }>("ChannelsView", (h, props, model) => {
  const query = local(model, "query", "");
  const selected = local<string | undefined>(model, "selected", undefined);
  const listed = props.listed();
  const listing = settled(listed);
  // The list as the last read that ended found it: none while it fails.
  const channels = loaded(listed) ?? [];
  const words = get(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = channels.filter((channel) => {
    const text = `${channel.id} ${channel.kind} ${channel.source} ${channel.title ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const chosen = channels.find((channel) => channel.id === get(selected));
  const select = (key: string | undefined) => set(selected, key);
  return h.div
    .class("dt-scope")
    .attr("aria-label", "Channels")
    .children(
      h.div
        .class("dt-toolbar")
        .attrs({ role: "toolbar", "aria-label": "Channels toolbar" })
        .children(
          FilterField(h, {
            props: { label: "Filter channels", placeholder: "Filter: id, kind, or plugin", value: get(query), onInput: (value) => set(query, value) },
          }),
        ),
      h.div.class("dt-split").children(
        h.div
          .class("dt-main")
          .attr("tabindex", "-1")
          .children(
            SelectableTable(h, {
              props: {
                label: "Channels",
                columns: [{ title: "Channel" }, { title: "Kind", class: "devtools-channels-kind" }, { title: "Plugin" }, { title: "Title" }],
                rows: shown,
                key: (channel) => channel.id,
                selected: get(selected),
                onSelect: select,
                onClear: () => select(undefined),
                empty:
                  listing === undefined
                    ? "Listing the channels…"
                    : listing._tag === "Failed"
                      ? h.span.class("dt-err").children(`Listing them failed: ${errorMessage(listing.error)}`)
                      : channels.length === 0
                        ? "No running host plugin serves one"
                        : "No channels match",
                children: (h, channel) => [
                  h.td.class("dt-code").children(channel.id),
                  h.td.class("dt-muted").children(channel.kind),
                  h.td(
                    h.button
                      .class("dt-link dt-code")
                      .on("click", () => (props.devtools.show(PLUGIN_PANEL, `host:${channel.source}`), undefined))
                      .children(channel.source),
                  ),
                  h.td(channel.title ?? ""),
                ],
              },
            }),
          ),
        chosen === undefined
          ? null
          : Details(h, {
              label: "Channel details",
              title: [h.strong.class("dt-code").children(chosen.id), h.span.class("dt-muted").children(chosen.kind)],
              onClose: () => select(undefined),
              children: [h.p(chosen.title ?? chosen.id), h.p.class("dt-muted").children(chosen.description ?? "No description.")],
            }),
      ),
      h.div
        .class("dt-status")
        .attr("role", "status")
        .children(h.span(`${channels.length} channels`), h.span(`${channels.filter((channel) => channel.kind === "stream").length} streams`)),
    );
});
