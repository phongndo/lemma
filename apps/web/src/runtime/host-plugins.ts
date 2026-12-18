import { get, set, state } from "@lemma/web/reactive";
import type { PluginChange, PluginStatus } from "@lemma/contracts";
import type { ClientService, HostPluginsService, NotifyService } from "@lemma/web";

const NONE: readonly string[] = [];

/**
 * The runtime's `HostPlugins`: the host's plugins, kept current from
 * `plugins-changed`, and what the host provides itself (`HostInfo.runtime`).
 * Changes throw; whoever asked reports how it went.
 */
export function createHostPlugins(client: ClientService, notify: NotifyService): { readonly plugins: HostPluginsService; readonly dispose: () => void } {
  const list = state<readonly PluginStatus[]>([]);
  const setList = (next: readonly PluginStatus[]) => set(list, next);
  /** The connection a call goes over: answers and events arrive in order on one, but not across two. */
  const connection = () => client.status().generation;
  // A list applies only while the connection it was asked on is the current one. On that connection, whatever arrives
  // last (the list, or a change it says) is the newest; an older connection's list arriving late is not.
  const refresh = async () => {
    const asked = connection();
    const next = await client.plugins();
    if (connection() === asked) setList(next);
  };
  const stops = [
    client.onConnect(() => void refresh().catch((error) => notify.report(error, "Sync failed"))),
    client.onEvent((event) => {
      if (event.type === "plugins-changed") setList(event.plugins);
    }),
  ];
  return {
    plugins: {
      list: () => get(list),
      runtime: () => client.info()?.runtime ?? NONE,
      refresh,
      restart: async (target: PluginStatus, options?: { force?: boolean }) => {
        await client.restartPlugin(target.id, options?.force ? { force: true } : undefined);
        await refresh();
      },
      // The row goes where `enabled` is set now: the user file unless the project file decides.
      setEnabled: async (target: PluginStatus, enabled: boolean) => {
        const result = await client.configure({ [target.id]: { enabled } }, target.scope === "project" ? { scope: "project" } : undefined);
        if (!result.deferred) await refresh();
        return result;
      },
      setConfig: async (target: PluginStatus, values: Readonly<Record<string, unknown>>) => {
        const result = await client.configure({ [target.id]: { values } }, target.configScope === "project" ? { scope: "project" } : undefined);
        if (!result.deferred) await refresh();
        return result;
      },
      edit: async (target: PluginStatus, change: Pick<PluginChange, "add" | "remove">) => {
        const result = await client.configure({ [target.id]: change }, target.configScope === "project" ? { scope: "project" } : undefined);
        if (!result.deferred) await refresh();
        return result;
      },
      reload: async () => {
        const result = await client.reload();
        if (!result.deferred) await refresh();
        return result;
      },
    },
    dispose: () => {
      for (const stop of stops) stop();
    },
  };
}
