import { Pane, Threads, Views } from "@lemma/threads";
import type { ThreadViewProps } from "@lemma/threads";
import { Notify, Slots, currentOwner, defineWebPlugin, effect, root, runWithOwner, ownSignal, untrack, view } from "@lemma/web";
import { iconView } from "@lemma/look";
import styles from "./trajectory.css?inline";
import { addCosts } from "./costs.ts";

type CreateTrajectory = typeof import("./view.ts").createTrajectory;

/** The trace of the thread's first view, when it is one: not in a tab. */
const MAIN = "trajectory";

/**
 * The session as the requests and tool runs behind it, like DevTools' Network panel. Each tab of it has its own
 * (filter, selection, scroll), kept while another tab shows, until the tab closes. Its code (`view.ts`) loads the
 * first time a trace shows, not with the page.
 */
export default defineWebPlugin({
  id: "threads.trajectory",
  styles,
  requires: { threads: Threads, notify: Notify, slots: Slots, pane: Pane },
  setup: ({ threads, notify, slots, pane }, plugin) => {
    const owner = currentOwner();
    const kept = new Map<string, { readonly component: ReturnType<CreateTrajectory>; readonly dispose: () => void }>();
    /** The tab's trace, made when it first shows; the plugin's, so it outlives being drawn. */
    const traceFor = (createTrajectory: CreateTrajectory, tab: string) => {
      const known = kept.get(tab);
      if (known !== undefined) return known.component;
      const made = untrack(() => runWithOwner(owner, () => root((dispose) => ({ component: createTrajectory({ threads, notify, slots, plugin }), dispose }))));
      kept.set(tab, made);
      return made.component;
    };
    /** The view's code once it has loaded, or why it could not. */
    const [loaded, setLoaded] = ownSignal<{ readonly create: CreateTrajectory } | { readonly error: unknown } | undefined>(undefined);
    let loading = false;
    const load = () => {
      if (loading) return;
      loading = true;
      import("./view.ts").then(
        ({ createTrajectory }) => setLoaded({ create: createTrajectory }),
        (error: unknown) => setLoaded({ error }),
      );
    };
    // Until its code loads it draws nothing; a load that fails throws where the trace is drawn, as the plugin's fault.
    const Trace = view<ThreadViewProps>("TrajectoryView", (h, props) => {
      const code = loaded();
      if (code === undefined) {
        load();
        return null;
      }
      if ("error" in code) throw code.error;
      const tab = props.tab ?? MAIN;
      return traceFor(code.create, tab)(h, { key: tab, props: {} });
    });
    effect(() => {
      const tabs = new Set([MAIN, ...pane.tabs().map((tab) => tab.id)]);
      for (const [tab, trace] of kept)
        if (!tabs.has(tab)) {
          trace.dispose();
          kept.delete(tab);
        }
    });
    slots.add(Views, {
      id: "trajectory",
      order: 10,
      title: "Trace",
      icon: iconView("trajectory"),
      letter: "t",
      component: Trace,
    });
    addCosts(threads, slots);
  },
});
