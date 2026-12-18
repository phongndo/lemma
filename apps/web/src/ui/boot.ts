import { Cause, Effect, Exit, Layer, Scope, Stream } from "effect";
import type { Context } from "effect";
import { BrowserHost } from "@effect/ui/html";
import { runPromise } from "@lemma/client";
import type { Host } from "@lemma/client";
import { errorMessage, faultMessage, toPluginStatus } from "@lemma/contracts";
import type { PluginStatus, ReloadResult, WebComposition, WebFile } from "@lemma/contracts";
import { Diagnostic, makeLoader, ReloadError, reportUnhandled } from "@lemma/core";
import { settlePaint } from "@lemma/web/paint";
import type { Loader, Plugin, PluginSource, ReloadReport, ReportedFault } from "@lemma/core";
import { catalog, faultHistory, planComposition, withReplacements } from "@lemma/composition";
import type { Plan } from "@lemma/composition";
import type { AnyRoute } from "@lemma/router";
import { createWebRuntime, provides } from "../runtime/index.ts";
import { routesOf, First, Root, Slots, get, providePageSlots, root, set, state, view, watch } from "@lemma/web";
import { createFileLoader } from "./files.ts";
import type { WebPluginsService, SlotsService } from "@lemma/web";

/**
 * Always on, with everything they need ("Needed by …"): the switches that turn
 * plugins back on, and the frame they are shown in. Without these a switch on
 * the Plugins page could take the page itself away; `?safe` is the way back
 * from a web half that breaks them.
 */
const PINNED: Readonly<Record<string, string>> = {
  "settings.plugins": "Where plugins are turned back on; replace it with a web half of your own instead of turning it off",
  "frame.shell": "Draws the frame every other view shows in, settings included; replace it with a web half of your own instead of turning it off",
  "frame.pages": "Shows the page the address names, settings included; replace it with a web half of your own instead of turning it off",
};
/** The keys of what the runtime provides (`WebPlugins.runtime`). */
const RUNTIME = provides.map((tag) => tag.key);
const EMPTY: WebComposition = { plugins: {}, enabledIn: {}, configIn: {}, files: [] };
/** How long the first paint waits for the host's rows before starting with the defaults. */
const FIRST_ROWS_MS = 3_000;

export interface BootOptions {
  readonly host: Host;
  readonly token: string | undefined;
  /** The app's own plugins, in order. The runtime they are written against is the boot's (`src/runtime/`), not among them. */
  readonly bundled: readonly Plugin[];
  /**
   * The app's own addresses, which links from outside the page name (`lemma
   * open`, a desktop deep link, a bookmark): known whatever plugins run, so one
   * whose page's plugin is off says so rather than that nothing lives there.
   */
  readonly appRoutes: readonly AnyRoute[];
  /** Loads the object web halves receive (see `createFileLoader`). */
  readonly api: () => Promise<unknown>;
  /** The contracts in it, by the module each is imported from (`WebPlugins.contracts`). */
  readonly contracts: Readonly<Record<string, object>>;
  readonly element: HTMLElement;
  /** `?safe`: ignore the rows and the plugin directories' files, running the app as shipped. */
  readonly safe: boolean;
}

/** What a development build puts on `window.lemma`: the running composition, for DevTools and the UI check (`scripts/check-ui.ts`). */
export interface DevApi {
  /** The page's slots, the running core's. */
  readonly slots: () => SlotsService;
  /** The plugins, as the Plugins page lists and switches them. */
  readonly plugins: WebPluginsService;
  /** The recent faults of each plugin. */
  readonly faults: ReturnType<typeof faultHistory>;
  /** A capability of the running composition (the runtime's, or a plugin's), or undefined when nothing provides it. */
  readonly service: <I, S>(tag: Context.Key<I, S>) => Promise<S | undefined>;
}

/** What an apply did: the report of the plan it landed, or why it refused the rows. Neither means it had nothing to apply. */
interface Applied {
  readonly report?: ReloadReport;
  readonly refused?: readonly string[];
}

const toResult = (report: ReloadReport | undefined): ReloadResult => ({
  started: report?.started ?? [],
  restarted: report?.restarted ?? [],
  stopped: report?.stopped ?? [],
});

const timeout = <A>(promise: Promise<A>, ms: number): Promise<A | undefined> =>
  Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);

/**
 * Runs the web app as a composition of web plugins on the kernel, planned from
 * the bundled plugins, the config's rows, and the web halves in the plugin
 * directories, over the runtime the app provides them (`createWebRuntime`),
 * and renders the `root` slot. A plugin is one id with a host half, a web
 * half, or both: its one row decides both, and a web half whose host half is
 * not running waits for it. A `web-changed` from the host (an edited config
 * file, a file added to `~/.lemma/plugins`, a switch on the Plugins page), or
 * a host half starting or stopping, is applied in place: only what changed,
 * and what depends on it, restarts.
 */
export async function boot(options: BootOptions): Promise<void> {
  const { host, safe } = options;
  const statuses = state<readonly PluginStatus[]>([]);
  const files = state<readonly WebFile[]>([]);
  const problems = state<readonly string[]>([]);
  const routes = state<readonly { readonly route: AnyRoute; readonly pluginId: string }[]>([]);
  const setStatuses = (next: readonly PluginStatus[]) => set(statuses, next);
  const setFiles = (next: readonly WebFile[]) => set(files, next);
  const setProblems = (next: readonly string[]) => set(problems, next);
  const setRoutes = (next: readonly { readonly route: AnyRoute; readonly pluginId: string }[]) => set(routes, next);
  const fileLoader = createFileLoader(options.token, options.api);
  let composition: WebComposition = EMPTY;
  /** What the running plan was made from: the rows and files, and which host halves ran (see `planFor`). */
  let planned: string | undefined;
  /** The running plan: what the last apply that landed made. The Plugins page and turning a plugin on read only it. */
  let plan!: Plan;
  /** How many applies have landed, and the last one's report: a change another apply landed first answers with it. */
  let landed: { readonly count: number; readonly report?: ReloadReport } = { count: 0 };
  /** The plan an apply under way would run, which the loader resolves plugins against until it lands or is refused. */
  let applying: Plan | undefined;
  let loader!: Loader;
  /** The page's slots, the running core's: set once it has started. */
  let slots!: SlotsService;
  let queue: Promise<unknown> = Promise.resolve();
  const toasted = new Set<string>();
  const faults = faultHistory();

  /** A capability of the running composition (the runtime's, or a plugin's), or undefined when nothing provides it. */
  const serviceOf = <I, S>(tag: Context.Key<I, S>): Promise<S | undefined> =>
    Effect.runPromiseExit(loader.core.run(tag)).then((exit) => (Exit.isSuccess(exit) ? exit.value : undefined));
  const refresh = async () => {
    const snapshot = await runPromise(loader.core.inspect);
    const infos = catalog({
      known: plan.known,
      composition: plan.composition,
      resolved: plan.resolved,
      snapshots: snapshot.plugins,
      hooks: snapshot.hooks,
      events: snapshot.events,
      registries: snapshot.registries,
      faults: faults.get(),
      problems: plan.problems,
      enabledIn: safe ? {} : composition.enabledIn,
      configIn: safe ? {} : composition.configIn,
      pinned: PINNED,
    });
    setStatuses(infos.map(toPluginStatus));
  };

  const service: WebPluginsService = {
    list: () => get(statuses),
    runtime: () => RUNTIME,
    files: () => get(files),
    routes: () => get(routes),
    problems: () => get(problems),
    safe,
    contracts: options.contracts,
    refresh,
    restart: async (plugin, restartOptions) => {
      await runPromise(
        loader.core.restart(plugin.id, restartOptions?.force ? { force: true } : undefined).pipe(
          Effect.withTracer(runtime.trace.tracer),
          Effect.tap((report) => Effect.sync(() => runtime.trace.applied("restart", report, [plugin.id]))),
          Effect.tapCause((cause) => Effect.sync(() => runtime.trace.refused("restart", describeFailure(cause).join("; "), [plugin.id]))),
        ),
      );
      await refresh();
    },
    // A plugin's one row decides both its halves: the host writes it and applies its own, and this page its web half.
    setEnabled: async (plugin, enabled) => {
      // Turning on a plugin that provides what another does turns that one off, as on the host.
      const rows = withReplacements(plan.known, plan.composition, { [plugin.id]: { enabled } });
      return applyWritten(() => host.host.configure(rows, composition.enabledIn[plugin.id] === "project" ? { scope: "project" } : undefined));
    },
    setConfig: (plugin, values) =>
      applyWritten(() => host.host.configure({ [plugin.id]: { values } }, composition.configIn[plugin.id] === "project" ? { scope: "project" } : undefined)),
  };
  const runtime = createWebRuntime({ host, plugins: service, appRoutes: options.appRoutes });
  /** New problems become warnings, once each; all of them stay listed on the Plugins page. */
  const report = (found: readonly string[]) => {
    setProblems(found);
    const fresh = found.filter((problem) => !toasted.has(problem));
    for (const problem of found) toasted.add(problem);
    for (const problem of fresh) {
      console.warn(`lemma web: ${problem}`);
      runtime.notify.toast({ level: "warning", source: "web", message: problem });
    }
  };

  /**
   * The host's plugins as planning reads them: the ids it has (a row naming one is its own, not one this page lacks),
   * and those not running, whose web halves wait. Until the host has listed them, every id may be its.
   */
  const hostHalves = () => {
    const list = runtime.hostPlugins.list();
    const known = list.length > 0;
    const ids = new Set(list.map((plugin) => plugin.id));
    const stopped = new Map(list.filter((plugin) => plugin.state !== "active").map((plugin) => [plugin.id, `its host half is ${plugin.state}`] as const));
    // What re-planning follows: the ids, and the states of those with a web half here, so a host-only plugin's restart
    // or fault re-plans nothing. (Before the first plan, the bundled ones.)
    const planned = (plan as Plan | undefined)?.known ?? [];
    const halved = new Set([...options.bundled.map((plugin) => plugin.id), ...planned.map(({ plugin }) => plugin.id)]);
    const key = JSON.stringify(list.map((plugin) => (halved.has(plugin.id) ? [plugin.id, plugin.state] : [plugin.id])));
    return { known, ids, stopped, key };
  };
  /**
   * The composition for these rows and files (`planComposition`): what cannot
   * run is left out, with what needs it, and said so; `errors` are what keeps
   * it from running at all (a pinned plugin that cannot).
   */
  const planFor = async (next: WebComposition) => {
    const loaded = safe ? { plugins: [], problems: [], retry: false } : await fileLoader.load(next.files);
    const halves = hostHalves();
    // Whether a required plugin runs is the host's to decide for its half: here, a web half waiting on its host half is
    // left out with a word rather than an error that would keep every later change from applying.
    const rows = Object.fromEntries(
      Object.entries(next.plugins).map(([id, row]) => [id, row.required === true && halves.stopped.has(id) ? { ...row, required: false } : row]),
    );
    const planned = planComposition({
      bundled: options.bundled,
      local: loaded.plugins,
      rows: safe ? {} : rows,
      pinned: Object.keys(PINNED),
      provided: runtime.services.provides,
      elsewhere: halves.known ? (id) => halves.ids.has(id) : () => true,
      elsewhereIds: [...halves.ids],
      // A plugin with a host half has its config's keys checked there, where that half declares all of them.
      keysCheckedElsewhere: halves.known ? (id) => halves.ids.has(id) : () => true,
      blocked: halves.stopped,
    });
    const said = (diagnostic: Diagnostic) => `${diagnostic.message}${diagnostic.suggestion === undefined ? "" : `. ${diagnostic.suggestion}`}`;
    return {
      plan: planned,
      /** A file failed in a way the next apply may not: that apply loads again, though the rows are the same. */
      retry: loaded.retry,
      errors: planned.diagnostics.filter((diagnostic) => diagnostic.severity === "error").map(said),
      // A plugin waiting on one that is off, or a web half on its host half, is what turning that one off means (and a
      // host half that failed is announced as its fault): the Plugins page shows it, unannounced.
      problems: [
        ...loaded.problems,
        ...planned.diagnostics
          .filter((diagnostic) => diagnostic.severity === "warning")
          .filter((diagnostic) => !planned.resolved.haltedBy.has(diagnostic.pluginId ?? "") && !halves.stopped.has(diagnostic.pluginId ?? ""))
          .map(said),
      ],
    };
  };
  const adopt = (next: Plan) => {
    plan = next;
    setRoutes(next.known.flatMap(({ plugin }) => routesOf(plugin).map((route) => ({ route, pluginId: plugin.id }))));
  };
  /**
   * Whether plugin `id` runs, for its stylesheets (a package's `lemma.styles`), which apply while it does: one with a web
   * half while the running plan runs it; one with none here while its row leaves it on.
   */
  const runs = (id: string): boolean => {
    if (!plan.known.some((entry) => entry.plugin.id === id)) return composition.plugins[id]?.enabled !== false;
    const entry = plan.resolved.composition.plugins[id];
    return entry !== undefined && entry.enabled !== false;
  };
  /**
   * Links the stylesheets that go with the running plan and its files. It runs after the plan lands, so a plan refused
   * restyles nothing. Safe mode links none, as it loads no file.
   */
  const restyle = () => fileLoader.styles(safe ? [] : composition.files, runs);
  const source: PluginSource = {
    resolve: (id) => {
      const found = (applying ?? plan).known.find((entry) => entry.plugin.id === id);
      return found !== undefined
        ? Effect.succeed(found.plugin)
        : Effect.fail(new Diagnostic({ severity: "error", pluginId: id, message: `No web app plugin "${id}"` }));
    },
  };
  const describeFailure = (cause: Cause.Cause<unknown>): string[] => {
    const failure = Cause.squash(cause);
    return failure instanceof ReloadError
      ? failure.diagnostics.map((diagnostic) => `${diagnostic.pluginId === undefined ? "" : `${diagnostic.pluginId}: `}${diagnostic.message}`)
      : [String(failure)];
  };

  /**
   * Applies the host's rows and files as they are when its turn comes, so a
   * change heard late cannot undo a newer one; unchanged ones are a no-op. One
   * at a time. A change that cannot start keeps the running composition (the
   * plugins it would replace go on as they were), and says why. With no host to
   * ask, nothing changes: the next connection asks again.
   */
  const apply = (): Promise<Applied> => {
    const run = queue.then(async (): Promise<Applied> => {
      if (safe) return {};
      const next = await host.web.composition().catch(() => undefined);
      if (next === undefined) return {};
      synced = host.status().generation;
      const key = JSON.stringify([next, hostHalves().key]);
      if (key === planned) return {};
      const made = await planFor(next);
      if (made.errors.length > 0) {
        report([...made.problems, ...made.errors]);
        return { refused: made.errors };
      }
      // The source resolves ids against the plan being applied; everything else reads the running one until it lands.
      applying = made.plan;
      const exit = await Effect.runPromiseExit(loader.apply(made.plan.resolved.composition).pipe(Effect.withTracer(runtime.trace.tracer))).finally(
        () => (applying = undefined),
      );
      if (Exit.isSuccess(exit)) runtime.trace.applied("reload", exit.value);
      else runtime.trace.refused("reload", describeFailure(exit.cause).join("; "));
      if (Exit.isSuccess(exit)) {
        adopt(made.plan);
        composition = next;
        restyle();
        // With a file to try again, the same rows are not yet applied: the next connection or change loads it again.
        planned = made.retry ? undefined : key;
        setFiles(next.files);
        landed = { count: landed.count + 1, report: exit.value };
      }
      await refresh();
      report(Exit.isSuccess(exit) ? made.problems : [...made.problems, ...describeFailure(exit.cause)]);
      return Exit.isSuccess(exit) ? { report: exit.value } : { refused: describeFailure(exit.cause) };
    });
    queue = run.catch(() => {});
    return run;
  };
  /**
   * Has the host write rows with `write`, applies them, and answers with what that did. Another apply may land them
   * first: the host's `web-changed`, or a host half that stopped. Then that apply's report answers. It rejects with why
   * when the page refuses the rows: the host has written them, and the page runs the plan it had.
   *
   * Unless the host deferred the change, it has started or stopped the plugin's host half by the time it answers, and
   * its `plugins-changed` may come later. The host's plugins are listed again first, so the plan has the host half as
   * it is, and a web half that waits on it starts in this apply, not in a later one this change does not answer with.
   * A listing that fails leaves the list as the host's events keep it.
   */
  const applyWritten = async (write: () => Promise<ReloadResult>): Promise<ReloadResult> => {
    const before = landed.count;
    const written = await write();
    if (written.deferred !== true) await runtime.hostPlugins.refresh().catch(() => {});
    const done = await apply();
    if (done.refused !== undefined) throw new Error(`The web app did not apply it: ${done.refused.join("; ")}`);
    return toResult(done.report ?? (landed.count > before ? landed.report : undefined));
  };

  // The first paint waits briefly for the rows, so a replaced part never flashes the bundled one.
  /** The connection generation whose rows were fetched; -1 until one fetch succeeds. */
  let synced = -1;
  const firstRows = safe
    ? undefined
    : host.web.composition().then((rows) => {
        synced = host.status().generation;
        return rows;
      });
  // And for the host's plugins, so a web half whose host half is not running never starts only to stop.
  const firstHalves = safe ? undefined : runtime.hostPlugins.refresh();
  // Both under one bound, so a slow host holds the first paint back FIRST_ROWS_MS at most, keeping the rows if they came.
  let rowsFound: WebComposition | undefined;
  await timeout(Promise.allSettled([firstRows?.then((rows) => (rowsFound = rows)), firstHalves]), FIRST_ROWS_MS);
  const initial = rowsFound ?? EMPTY;
  const scope = await runPromise(Scope.make());
  /**
   * Starts `planned` with what can start: a plugin that fails is left failed, unless it is pinned or a pinned plugin
   * needs it. The runtime's slots and router are built for the loader, and released with it.
   */
  const start = (planned: Plan) =>
    Effect.runPromiseExit(
      Scope.provide(
        makeLoader({ source, composition: planned.resolved.composition, partialStart: { required: planned.required }, provide: runtime.services }).pipe(
          Effect.withTracer(runtime.trace.tracer),
        ),
        scope,
      ),
    );
  let first = await planFor(initial);
  adopt(first.plan);
  let made = first.errors.length > 0 ? undefined : await start(first.plan);
  let bootProblems = [...first.problems, ...first.errors];
  if (made !== undefined && Exit.isSuccess(made)) {
    composition = initial;
    // As in `apply`: with a file to try again, the next apply loads it again, though the rows are the same.
    planned = first.retry ? undefined : JSON.stringify([initial, hostHalves().key]);
  } else {
    // Rows or files that keep the app's own frame from starting still leave the app as shipped.
    if (made !== undefined) bootProblems = [...bootProblems, ...describeFailure(made.cause)];
    runtime.trace.refused("start", (made === undefined ? first.errors : describeFailure(made.cause)).join("; "));
    first = await planFor(EMPTY);
    adopt(first.plan);
    made = await start(first.plan);
    if (Exit.isFailure(made)) throw new Error(`The web app cannot start: ${describeFailure(made.cause).join("; ")}`);
  }
  loader = made.value;
  restyle();
  slots = await runPromise(loader.core.run(Slots));
  // The look the last load remembered stays only if a plugin painted it again.
  settlePaint();
  const started = (await runPromise(loader.core.inspect)).plugins;
  runtime.trace.started(started);
  // Plugins that failed to start, left failed: no fault stream existed yet to hear them.
  for (const plugin of started) {
    if (plugin.state !== "failed" || plugin.fault === undefined) continue;
    faults.record(plugin.fault as ReportedFault);
    bootProblems = [...bootProblems, `"${plugin.id}" failed to start: ${faultMessage(plugin.fault)}`];
  }
  setFiles(composition.files);
  await refresh();
  // A host half starting or stopping starts or stops its web half: planned again with the same rows. For the page's life.
  root(() =>
    watch(
      () => hostHalves().key,
      () => void apply(),
      { defer: true },
    ),
  );

  // Development builds: the running composition for DevTools and the UI check (`scripts/check-ui.ts`).
  if (import.meta.env.DEV) Object.assign(window, { lemma: { slots: () => slots, plugins: service, faults, service: serviceOf } });
  // Parts anywhere on the page find their providers through these.
  providePageSlots(slots);
  // The frame failing leaves nothing that could say so: the page says it itself, with the way back.
  const Page = view("Page", (h) =>
    First(h, {
      slot: Root,
      fallback: () => {
        const failed = slots.failures(Root)[0];
        if (failed === undefined) return null;
        return h.main
          .class("boot-failed")
          .attr("role", "alert")
          .children(
            h.p(
              `The app's frame${failed.pluginId === undefined ? "" : `, from the “${failed.pluginId}” plugin,`} failed: `,
              h.code(errorMessage(failed.error)),
            ),
            h.p(h.a.attr("href", "?safe").children("Open the app as shipped"), ", without your plugins and rows, to fix it."),
          );
      },
    }),
  );
  Effect.runFork(Layer.launch(BrowserHost.mount(Page, {}, options.element)));
  report(bootProblems);

  // A call a plugin made, refused because it has stopped (`PluginStopped`), is expected: no error for the console. What a
  // plugin's work raised that can be told is its fault, reported below; the browser logs it too, as it does the rest, since
  // a plugin that has stopped records no fault.
  const unhandled = (event: { readonly preventDefault: () => void }, error: unknown) => {
    if (reportUnhandled(error).kind === "stopped") event.preventDefault();
  };
  window.addEventListener("unhandledrejection", (event) => unhandled(event, event.reason));
  window.addEventListener("error", (event) => unhandled(event, event.error));
  Effect.runFork(
    Stream.runForEach(loader.core.faults, (fault) =>
      Effect.promise(async () => {
        console.error(`lemma web: ${fault.message}`, Cause.pretty(fault.cause));
        faults.record(fault);
        // A refresh that fails (the core closing) still has the fault told. A rejection here would end the stream, and
        // no later fault would be told.
        await refresh().catch((error: unknown) => console.error("lemma web: cannot list the plugins after a fault", error));
        runtime.notify.toast({ level: "error", source: fault.pluginId, message: faultMessage(fault) });
      }),
    ),
  );
  if (safe) return;
  host.onEvent((event) => {
    if (event.type === "web-changed") void apply();
  });
  // A first reply slower than the first paint still applies.
  void firstRows?.then(
    () => apply(),
    () => {},
  );
  // Read again on every connection whose rows this page has not read: rows and files may have changed while it was down.
  host.onStatus((status) => {
    if (status.state === "connected" && status.generation !== synced) void apply();
  });
}
