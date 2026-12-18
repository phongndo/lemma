import { signal } from "@lemma/web";
import type { ChannelInfo } from "@lemma/contracts";
import type { ClientService, SlotItem } from "@lemma/web";
import type { DevtoolsPanel, DevtoolsService } from "@lemma/devtools/web";
import type { PanelOf } from "./lazy.ts";

/** The channels host plugins serve, listed on every connection and kept current from `channels-changed`. */
export function channelsPanel(
  panelOf: PanelOf,
  client: ClientService,
  devtools: DevtoolsService,
  onCleanup: (fn: () => void) => void,
): SlotItem<DevtoolsPanel> {
  const [channels, setChannels] = signal<readonly ChannelInfo[]>([]);
  onCleanup(client.onConnect(() => void client.channel.list().then(setChannels, () => {})));
  onCleanup(
    client.onEvent((event) => {
      if (event.type === "channels-changed") setChannels(event.channels);
    }),
  );
  return {
    id: "devtools.channels",
    order: 16,
    title: "Channels",
    component: panelOf("ChannelsView", { devtools, channels }),
    snapshot: () => channels(),
  };
}
