import { Effect, Schema } from "effect";
import type { Context } from "effect";
import { ConfigField, ConfigValues } from "./config.ts";
import { CompositionInfo, ConfigScope, FaultRecord, faultMessage, HookUse, PluginSource, RegistryUse } from "./host.ts";
import type { HostControl, Paths, PluginInfo } from "./host.ts";

/*
 * The host as clients see it through `RuntimeRpcs`: who it is, what its
 * plugins are doing, what a reload changed, and how its errors read.
 */

/**
 * An error as clients receive it. A domain error maps to `HostError` at the
 * boundary, keeping its `_tag` as `tag` and its `reason` (or, with none, its
 * tag) as `code`. Check one with its domain's check (`isSessionError(error,
 * "NotFound")`), which reads the error the same in the host and in a client,
 * and the runtime's own with `isHostError`.
 */
export class HostError extends Schema.TaggedError<HostError>()("HostError", {
  code: Schema.String,
  message: Schema.String,
  /** Plugin, session, or provider the error concerns, when known. */
  subject: Schema.optional(Schema.String),
  /** The domain error's `_tag` (`SessionError`); absent from the runtime's own failures. */
  tag: Schema.optional(Schema.String),
}) {}

/**
 * The codes of the runtime's own failures, which carry no `tag`. `NotFound`
 * with a channel's id as `subject`: no plugin serves it. `Withdrawn`: its
 * plugin left while the call waited. `Unavailable`: the host is starting.
 * `InvalidPayload`, `Mismatch`: what the client sent does not fit. `Failed`,
 * `Unknown`: a failure that is not a domain error, such as a defect.
 */
export type HostErrorCode = "NotFound" | "Withdrawn" | "Unavailable" | "InvalidPayload" | "Mismatch" | "Failed" | "Unknown";

/** Whether `error` is the runtime's own failure `code`, about `subject` when one is given: never a domain error. */
export const isHostError = <C extends HostErrorCode>(error: unknown, code: C, subject?: string): error is HostError & { readonly code: C } =>
  error instanceof HostError && error.tag === undefined && error.code === code && (subject === undefined || error.subject === subject);

/** The reasons a domain error carries; for one with none, its tag. */
type ReasonOf<E extends { readonly _tag: string }> = E extends { readonly reason: infer R extends string } ? R : E["_tag"];

/**
 * What a domain's check finds: its error with that reason, thrown in the host, or the `HostError` a client receives for
 * it. Narrow, so a check that fails leaves the error's type as it was.
 */
export type ErrorFound<E extends { readonly _tag: string }, R extends string> =
  | (E & (E extends { readonly reason: string } ? { readonly reason: R } : unknown))
  | (HostError & { readonly tag: E["_tag"]; readonly code: R });

/**
 * A domain's check for its error, `tag`: whether `error` is that error, with
 * `reason` when one is given, thrown in the host or received by a client.
 * Its contract exports it beside the error: `export const isSessionError =
 * errorCheck<SessionError>("SessionError")`.
 */
export const errorCheck =
  <E extends { readonly _tag: string }>(tag: E["_tag"]) =>
  <R extends ReasonOf<E> = ReasonOf<E>>(error: unknown, reason?: R): error is ErrorFound<E, R> => {
    if (error instanceof HostError) return error.tag === tag && (reason === undefined || error.code === reason);
    if (typeof error !== "object" || error === null || (error as E)._tag !== tag) return false;
    return reason === undefined || ((error as { readonly reason?: unknown }).reason ?? tag) === reason;
  };

/**
 * One plugin the host knows, as clients see it. `enabled` is the config files'
 * choice; `state` is the core's, `disabled` when the plugin is not loaded. A
 * plugin can be enabled yet unloaded when a capability it requires comes from a
 * plugin that is off: `haltedBy` then names that plugin.
 */
export const PluginStatus = Schema.Struct({
  id: Schema.String,
  version: Schema.optional(Schema.String),
  source: PluginSource,
  /** A local plugin with a bundled plugin's id runs instead of it. */
  shadows: Schema.optional(Schema.Boolean),
  enabled: Schema.Boolean,
  /** The config file whose row sets `enabled`; absent when neither does. */
  scope: Schema.optional(ConfigScope),
  /** Why this plugin cannot be turned off: it is pinned by the app, or a pinned plugin needs what it provides. */
  locked: Schema.optional(Schema.String),
  /** Capability keys. */
  provides: Schema.Array(Schema.String),
  requires: Schema.Array(Schema.String),
  /** The domain contracts it is written against, and implements, as `name@version` (`ContractVersions` in `@lemma/core`). */
  uses: Schema.optional(Schema.Array(Schema.String)),
  implements: Schema.optional(Schema.Array(Schema.String)),
  /**
   * Folders of things other plugins read, by kind, as its package's manifest names them (`"resources": { "skills":
   * "./skills" }`): absolute paths on the host. The plugin that reads a kind finds them here.
   */
  resources: Schema.optional(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  state: Schema.Literals(["pending", "activating", "active", "draining", "closed", "failed", "disabled"]),
  fault: Schema.optional(Schema.Struct({ phase: Schema.String, operation: Schema.optional(Schema.String), message: Schema.String })),
  /** The plugin whose failure or absence keeps this one from running. */
  haltedBy: Schema.optional(Schema.String),
  /** Why it is left out though enabled: it does not decode its config, is written for another API, or failed to start with the host. */
  problem: Schema.optional(Schema.String),
  /** Its settings form, projected from its config Schema; absent when it takes no config. */
  configFields: Schema.optional(Schema.Array(ConfigField)),
  /** The config it runs with, as the form shows it. */
  config: Schema.optional(ConfigValues),
  /** The config file whose row sets `config`; absent when neither does. */
  configScope: Schema.optional(ConfigScope),
  /** Hooks its running instance intercepts. */
  hooks: Schema.optional(Schema.Array(HookUse)),
  /** Events its running instance observes. */
  observes: Schema.optional(Schema.Array(Schema.String)),
  /** Registries its running instance contributes to, with how many items. */
  contributes: Schema.optional(Schema.Array(RegistryUse)),
  /** Its recent faults, newest first, across restarts. */
  faults: Schema.optional(Schema.Array(FaultRecord)),
});
export type PluginStatus = typeof PluginStatus.Type;

/** A plugin as clients see it: its fault in a line, and `disabled` when the core has not loaded it (off, or waiting on one that is). */
export const toPluginStatus = (info: PluginInfo): PluginStatus => {
  const { fault, state, ...rest } = info;
  return {
    ...rest,
    state: state ?? "disabled",
    ...(fault === undefined
      ? {}
      : { fault: { phase: fault.phase, ...(fault.operation === undefined ? {} : { operation: fault.operation }), message: faultMessage(fault) } }),
  };
};

/** The states of a plugin that is loaded and has not failed or stopped. */
const RUNNING: ReadonlySet<PluginInfo["state"]> = new Set(["pending", "activating", "active", "draining"]);

/**
 * The folders of one kind of resource (`PluginStatus.resources`) that running plugins' packages name, once each, in
 * the order the plugins are listed (bundled, the user's, a project's), with where each came from: what the plugin
 * reading that kind looks in, beside its own places. A plugin turned off, left out, halted, or failed brings none.
 */
export const resourcesOf = (plugins: readonly PluginInfo[], kind: string): readonly { readonly dir: string; readonly source: PluginStatus["source"] }[] => {
  const seen = new Set<string>();
  return plugins.flatMap((plugin) =>
    plugin.enabled && RUNNING.has(plugin.state)
      ? (plugin.resources?.[kind] ?? []).filter((dir) => !seen.has(dir) && seen.add(dir)).map((dir) => ({ dir, source: plugin.source }))
      : [],
  );
};

/** What a reload or configure changed, as clients report it. */
export const ReloadResult = Schema.Struct({
  started: Schema.Array(Schema.String),
  restarted: Schema.Array(Schema.String),
  stopped: Schema.Array(Schema.String),
  /** Plugins the change left failed or halted (`ReloadReport.failed`). */
  failed: Schema.optional(Schema.Array(Schema.String)),
  /** Checked and answered now, and applied once the work asking for it has ended; see `ChangeReport`. */
  deferred: Schema.optional(Schema.Boolean),
});
export type ReloadResult = typeof ReloadResult.Type;

/**
 * What a reload or config change did, in a phrase (`started x; restarted y; failed z`), leaving out
 * `except`, the plugin the caller already names; undefined when it changed nothing.
 */
export const describeReload = (result: Pick<ReloadResult, "started" | "restarted" | "stopped" | "failed">, except?: string): string | undefined => {
  const phrase = (verb: string, ids: readonly string[] | undefined) => {
    const named = (ids ?? []).filter((id) => id !== except);
    return named.length > 0 ? `${verb} ${named.join(", ")}` : "";
  };
  const parts = [
    phrase("started", result.started),
    phrase("restarted", result.restarted),
    phrase("stopped", result.stopped),
    phrase("failed", result.failed),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join("; ") : undefined;
};

export const HostInfo = Schema.Struct({
  version: Schema.String,
  cwd: Schema.String,
  home: Schema.String,
  /** The profile it runs for (`Paths.profile`); absent for the default. */
  profile: Schema.optional(Schema.String),
  composition: CompositionInfo,
  /** What the host provides itself, by capability key (`HostControl.runtime`): a plugin requiring one needs no plugin for it. */
  runtime: Schema.Array(Schema.String),
  /** Its process (`HostControl.process`). */
  pid: Schema.optional(Schema.Number),
  /** Epoch milliseconds. */
  startedAt: Schema.optional(Schema.Number),
  /** What started it, as it said (`LEMMA_STARTED_BY`): `cli`, `desktop`, `service`; absent when it was run by hand. */
  startedBy: Schema.optional(Schema.String),
  /** True when it runs in safe mode (`--safe`): the bundled plugins as shipped, reading no config file or plugin file. */
  safe: Schema.optional(Schema.Boolean),
});
export type HostInfo = typeof HostInfo.Type;

/** What a host says of itself (`Host.Info`) but its version, which its transport gives. */
export const runtimeInfo = (
  control: Context.Service.Shape<typeof HostControl>,
  paths: Context.Service.Shape<typeof Paths>,
): Effect.Effect<Omit<HostInfo, "version">> =>
  Effect.map(control.composition, (composition) => ({
    cwd: paths.cwd,
    home: paths.home,
    ...(paths.profile === undefined ? {} : { profile: paths.profile }),
    composition,
    runtime: control.runtime,
    pid: control.process.pid,
    startedAt: control.process.startedAt,
    ...(control.process.startedBy === undefined ? {} : { startedBy: control.process.startedBy }),
    ...(control.process.safe ? { safe: true } : {}),
  }));

/**
 * The version of what the host serves on the wire (`RuntimeRpcs`, and its encoding, which Effect's RPC owns): 7 since
 * a `HostError` keeps its domain error's `tag`, which a domain's check reads (a client of 6 would read none, and find no
 * domain error), 6 since
 * it says who started it (`Host.Info`'s `pid`, `startedAt`, `startedBy`) and who is attached (`Host.Clients`), 5 since
 * the web app's calls and events are named for it (`Web.Composition`, `web-changed`, `/api/web`), 4 since a plugin's
 * one row decides its host and web halves alike (`Host.Configure` writes every row), 3 since it serves the runtime's calls and events only, each domain reached through its channels, 2 since Lemma moved to
 * Effect 4, 1 before (a host whose `/api/health` names none). A client and a host speaking different versions cannot
 * talk, so a client whose calls fail asks `/api/health` to say why.
 */
export const HOST_PROTOCOL = 7;
