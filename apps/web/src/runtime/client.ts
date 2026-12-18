import { computed, get, peek, set, state } from "@lemma/web/reactive";
import { follow } from "@lemma/client";
import type { ConnectionStatus, Host } from "@lemma/client";
import type { HostError, HostInfo } from "@lemma/contracts";
import type { ClientService } from "@lemma/web";

/**
 * The page's one connection as the runtime's `Client`, for as long as the
 * page runs: nothing a plugin does reconnects it. Models resync on every
 * reconnect, and follow the domains' streams through it.
 */
export function createClient(host: Host): { readonly client: ClientService; readonly dispose: () => void } {
  const status = state<ConnectionStatus>(host.status());
  const info = state<HostInfo | undefined>(undefined);
  const syncs = new Set<() => void>();
  const connected = computed(() => get(status).state === "connected");
  let generation = 0;
  // One model's resync failing leaves the others' to run.
  const run = (sync: () => void) => {
    try {
      sync();
    } catch (error) {
      console.error("lemma web: a resync failed", error);
    }
  };
  const dispose = host.onStatus((next) => {
    set(status, next);
    if (next.state !== "connected" || next.generation === generation) return;
    generation = next.generation;
    // Applied only while its connection is the newest: an older one's answering late would put back what it knew.
    const asked = generation;
    void host.host.info().then(
      (value) => {
        if (generation === asked) set(info, value);
      },
      () => {},
    );
    for (const sync of syncs) run(sync);
  });
  const onConnect = (sync: () => void) => {
    syncs.add(sync);
    if (peek(connected)) run(sync);
    return () => void syncs.delete(sync);
  };
  return {
    client: {
      status: () => get(status),
      connected: () => get(connected),
      info: () => get(info),
      onEvent: host.onEvent,
      onConnect,
      channel: host.channel,
      // The reopen policy every client of the host's streams shares, over this connection.
      follow: ((target: string, payload: unknown, onElement: (element: unknown) => void, onEnd?: (error?: HostError | Error) => void) =>
        follow(host, target, payload, onElement, onEnd)) as ClientService["follow"],
      plugins: () => host.host.plugins(),
      restartPlugin: (pluginId, options) => host.host.restartPlugin(pluginId, options?.force === undefined ? undefined : { force: options.force }),
      reload: () => host.host.reload(),
      configure: (plugins, options) => host.host.configure(plugins, options?.scope === undefined ? undefined : { scope: options.scope }),
      inspectors: () => host.host.inspectors(),
      inspect: (id) => host.host.inspect(id),
      web: {
        composition: () => host.web.composition(),
      },
    },
    dispose,
  };
}
