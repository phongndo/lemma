import { createLoads } from "@lemma/web/ops";
import type { Load } from "@lemma/web/ops";
import type { ChannelInfo } from "@lemma/contracts";
import type { ClientService, SlotItem } from "@lemma/web";
import type { DevtoolsPanel, DevtoolsService } from "@lemma/devtools/web";
import type { PanelOf } from "./lazy.ts";

/** The channels as listed: on their way (with how the read before ended), found, or failed. */
export type ChannelsListed = Load<readonly ChannelInfo[]> | undefined;

/**
 * The channels host plugins serve, listed on every connection and kept current from `channels-changed`. Only the
 * latest list applies, and the one before shows while it is on its way. A failed list shows as failed, not as none.
 */
export function channelsPanel(
  panelOf: PanelOf,
  client: ClientService,
  devtools: DevtoolsService,
  onCleanup: (fn: () => void) => void,
): SlotItem<DevtoolsPanel> {
  const lists = createLoads<"channels", readonly ChannelInfo[]>();
  const list = (fetch: () => Promise<readonly ChannelInfo[]>) => void lists.load("channels", fetch).catch(() => {});
  onCleanup(client.onConnect(() => list(() => client.channel.list())));
  onCleanup(
    client.onEvent((event) => {
      if (event.type === "channels-changed") list(async () => event.channels);
    }),
  );
  const listed = (): ChannelsListed => lists.of("channels");
  return {
    id: "devtools.channels",
    order: 16,
    title: "Channels",
    component: panelOf("ChannelsView", { devtools, listed }),
    snapshot: () => lists.value("channels") ?? [],
  };
}
