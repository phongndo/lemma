import type { WebPluginContext } from "./define.ts";

/*
 * Each running web plugin's handle, by id. A component reaches its plugin's handle (`action`, `after`, `listen`) by
 * being made in that plugin's `setup`, which hands the handle to it: Effect UI views run apart from whoever draws
 * them, so there is no ambient plugin to look up while drawing.
 */

/** Each running web plugin's context, by id, while it runs: set as its setup starts, removed as it stops. */
export const owners = new Map<string, WebPluginContext<unknown>>();

/** The handle of the running plugin `id`, if it runs. */
export const pluginById = (id: string | undefined): WebPluginContext<unknown> | undefined => (id === undefined ? undefined : owners.get(id));
