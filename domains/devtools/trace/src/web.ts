import { Devtools, DevtoolsPanels, TRACE_PANEL } from "@lemma/devtools/web";
import type { DevtoolsService } from "@lemma/devtools/web";
import type { LedgerRecord } from "@lemma/sessions";
import { TrajectoryActions } from "@lemma/threads";
import { Client, defineWebPlugin, effect, HostPlugins, lazyViews, memo, on, PageTrace, Router, ownSignal, Slots, view, WebPlugins } from "@lemma/web";
import type { Accessor, ClientService, PageTraceService, PluginsService, RouterService, WebPluginContext } from "@lemma/web";
import styles from "./trace.css?inline";

export type Which = "host" | "page";
export type Mode = "spans" | "plugins" | "changes" | "faults";

/** What the panel shows: kept by the plugin, so the panel drawn again (another tab, then this one) shows it still. */
export interface PanelState {
  readonly which: Accessor<Which>;
  readonly setWhich: (which: Which) => void;
  readonly mode: Accessor<Mode>;
  readonly setMode: (mode: Mode) => void;
  readonly query: Accessor<string>;
  readonly setQuery: (query: string) => void;
}

export interface Deps {
  readonly state: PanelState;
  readonly client: ClientService;
  readonly page: PageTraceService;
  readonly devtools: DevtoolsService;
  readonly router: RouterService;
  readonly host: PluginsService;
  readonly web: PluginsService;
  /** The plugin's handle: reading the trace runs as its action. */
  readonly plugin: Pick<WebPluginContext<unknown>, "action">;
}

/**
 * The panel, its code (`panel.ts`, or what `load` brings) loaded the first time the devtools show it, apart from the
 * page's first script (`lazyViews`). It draws nothing while the code loads. Make it in setup: a load that fails is the
 * plugin's fault, and the panel drawn next loads again.
 */
export const lazyPanel = (deps: Deps, load: () => Promise<typeof import("./panel.ts")> = () => import("./panel.ts")) => {
  const Panel = lazyViews(load)("TracePanel");
  return view("TracePanelLoader", (h) => Panel(h, { props: { deps } }));
};

/**
 * Takes each subject the devtools are shown the Trace panel with, as it is asked, before the panel draws: drawn again,
 * the panel keeps its state. A subject asked again is taken again (`asked`), so the filter it set comes back. Asks
 * of other panels take nothing. With a provider of `Devtools` that lacks `asked`, a subject is taken when it changes.
 */
export const followAsks = (devtools: DevtoolsService, take: (subject: string) => void) => {
  const asked = memo(() => devtools.asked?.(TRACE_PANEL) ?? devtools.subject(TRACE_PANEL));
  effect(
    on(asked, (ask) => {
      if (ask !== undefined) take(typeof ask === "string" ? ask : ask.subject);
    }),
  );
};

/** The trace a trajectory record's work left: its tool call's, or its step's. */
const subjectOf = (record: LedgerRecord): string | undefined =>
  record.kind === "tool" ? `tool:${record.run.call.id}` : record.kind === "assistant" ? `step:${record.step.stepId}` : undefined;

/**
 * The web half of `devtools.trace`: the host's trace, and the page's, as a devtools panel, and a way there from a
 * trajectory's records. It runs while the host half does.
 */
export default defineWebPlugin({
  id: "devtools.trace",
  styles,
  requires: {
    slots: Slots,
    client: Client,
    page: PageTrace,
    devtools: Devtools,
    router: Router,
    host: HostPlugins,
    web: WebPlugins,
  },
  setup: ({ slots, client, page, devtools, router, host, web }, plugin) => {
    const [which, setWhich] = ownSignal<Which>("host");
    const [mode, setMode] = ownSignal<Mode>("spans");
    const [query, setQuery] = ownSignal("");
    const state: PanelState = { which, setWhich, mode, setMode, query, setQuery };
    /** A subject: `trace:page` picks the page's trace (the host's otherwise), and the rest is the filter. */
    const take = (asked: string) => {
      const words = asked.split(/\s+/);
      setWhich(words.includes("trace:page") ? "page" : "host");
      setMode("spans");
      setQuery(words.filter((word) => !word.startsWith("trace:")).join(" "));
    };
    followAsks(devtools, take);
    const deps: Deps = { state, client, page, devtools, router, host, web, plugin };
    // After the dock's own panels (the inspectors are at 50).
    slots.add(DevtoolsPanels, { id: TRACE_PANEL, order: 60, title: "Trace", component: lazyPanel(deps) });
    slots.add(TrajectoryActions, {
      id: "devtools.trace.show",
      label: "Show in trace",
      when: (record) => subjectOf(record) !== undefined,
      // Taken here too, for a provider of `Devtools` that lacks `asked`: the same record asked again, after the filter changed, shows it again.
      run: (record) => {
        take(subjectOf(record)!);
        devtools.show(TRACE_PANEL, subjectOf(record)!);
      },
    });
  },
});
