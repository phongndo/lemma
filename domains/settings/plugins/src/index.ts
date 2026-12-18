import { KERNEL_LABEL, describeReload } from "@lemma/contracts";
import { Actions } from "@lemma/actions";
import { PluginTabs, SectionIds, Settings, SettingsGroups, SettingsSections } from "@lemma/settings";
import type { PluginTab } from "@lemma/settings";
import type { PluginStatus } from "@lemma/contracts";
import { Client, HostPlugins, Notify, Slots, WebPlugins, defineWebPlugin, memo, ownSignal, view } from "@lemma/web";
import { createOps } from "@lemma/web/ops";
import type { Content, LiveH, PluginsService } from "@lemma/web";
import { RefreshIcon, Spinner, iconView } from "@lemma/look";
import { PluginsInspector, faults, overview, settingsTab } from "./inspector.ts";
import type { Confirmation, Inspector, Selection, Tab } from "./inspector.ts";
import { describeState, pluginText } from "./plugins.ts";
import type { PluginKind } from "./plugins.ts";
import { wiring } from "./wiring.ts";
import styles from "./plugins-page.css?inline";

const SECTION = SectionIds.plugins;
const DEFAULT_TAB = "plugins.overview";

/** The Plugins section: the inspector over the host's plugins and this web app's. */
export default defineWebPlugin({
  id: "settings.plugins",
  styles,
  requires: { client: Client, notify: Notify, settings: Settings, slots: Slots, host: HostPlugins, webPlugins: WebPlugins },
  setup: ({ client, notify, settings, slots, host, webPlugins }, plugin) => {
    // In the address (`?plugin=agent&kind=host&tab=…&filter=…`): a link, a reload, and back and forward return to them, and
    // settings reopen the section as it was left.
    const params = () => (settings.section() === SECTION ? settings.params() : {});
    const selected = memo<Selection | undefined>(
      () => {
        const { plugin: id, kind } = params();
        return id === undefined ? undefined : { kind: kind === "web" ? "web" : "host", id };
      },
      { equals: (a, b) => a?.kind === b?.kind && a?.id === b?.id },
    );
    const tab = (): Tab => params().tab ?? DEFAULT_TAB;
    const setTab = (next: Tab) => settings.setParams({ tab: next === DEFAULT_TAB ? undefined : next });
    // A memo: a change of selection or tab in the address is no change of filter.
    const filter = memo(() => params().filter ?? "");
    const setFilter = (next: string) => settings.setParams({ filter: next === "" ? undefined : next });
    const [confirming, setConfirming] = ownSignal<Confirmation | undefined>(undefined);
    // Each change by what it changes (`<kind>:<id>`, or "reload"), so its end clears only its own.
    const changes = createOps<string>();
    const services: Readonly<Record<PluginKind, PluginsService>> = { host, web: webPlugins };
    /** Runs one change at a time: one asked for while another runs is refused, as the page's controls are off then. */
    const run = (key: string, action: () => Promise<void>): Promise<void> => (changes.busy() ? Promise.resolve() : changes.run(key, undefined, action));
    const running = (key: string) => changes.of(key)?._tag === "Running";
    // The host defers a change asked for here only when it restarts the transport serving the request: it applies once
    // the reply is out, dropping the connection.
    const deferredNote = "the host restarts the transport once this reply is out, and this page reconnects";
    /** Whether the page shows the Settings tab of `kind`'s plugin `id`, whose form says how a save of it failed. */
    const showsForm = (kind: PluginKind, id: string) => {
      const shown = selected();
      return settings.section() === SECTION && tab() === "plugins.settings" && shown?.kind === kind && shown.id === id;
    };

    const inspector: Inspector = {
      client,
      webPlugins,
      slots,
      services,
      selected,
      select: (next) => {
        settings.setParams({ plugin: next?.id, kind: next?.kind });
        setConfirming(undefined);
      },
      tab,
      setTab,
      confirming,
      setConfirming,
      busy: changes.busy,
      running,
      restart: (kind, target, force) =>
        void run(`${kind}:${target.id}`, async () => {
          try {
            await services[kind].restart(target, force ? { force } : undefined);
            notify.toast({ level: "info", message: `Restarted ${target.id}` });
          } catch (error) {
            notify.report(error, `Restart of ${target.id} failed`);
          }
        }),
      toggle: (kind, target, enabled) =>
        void run(`${kind}:${target.id}`, async () => {
          const verb = enabled ? "on" : "off";
          try {
            const result = await services[kind].setEnabled(target, enabled);
            if (result.deferred) {
              notify.toast({ level: "info", message: `Turned ${target.id} ${verb}; ${deferredNote}` });
              return;
            }
            const after = services[kind].list().find((candidate) => candidate.id === target.id);
            // What runs is what the files say; if another file still decides the other way, say so rather than claim success.
            if (after !== undefined && after.enabled !== enabled) {
              notify.toast({
                level: "warning",
                message: `${target.id} is still ${after.enabled ? "on" : "off"}: the ${after.scope ?? "user"} config decides it`,
              });
              return;
            }
            const also = describeReload(result, target.id);
            notify.toast({ level: "info", message: `Turned ${target.id} ${verb}${also === undefined ? "" : `; ${also}`}` });
          } catch (error) {
            notify.report(error, `Could not turn ${target.id} ${verb}`);
          }
        }),
      // A save that fails rejects, so the form shows why at the field it saved (`ConfigFormProps.onSave`). One asked for
      // while another change runs is refused the same way: nothing was saved. Once the page shows another plugin or tab
      // (a field is saved as it is left, by a click elsewhere), the form is gone, so a report says why instead.
      configure: (kind, target, values) =>
        changes.busy()
          ? Promise.reject(new Error("Another change is running: save again once it ends"))
          : run(`${kind}:${target.id}`, async () => {
              const fields = Object.keys(values).join(", ");
              let result: Awaited<ReturnType<PluginsService["setConfig"]>>;
              try {
                result = await services[kind].setConfig(target, values);
              } catch (error) {
                if (!showsForm(kind, target.id)) notify.report(error, `Could not save ${target.id} ${fields}`);
                throw error;
              }
              const also = describeReload(result, target.id);
              notify.toast({
                level: "info",
                message: `Saved ${target.id} ${fields}${result.deferred ? `; ${deferredNote}` : also === undefined ? "" : `; ${also}`}`,
              });
            }),
    };
    /** A tab of the inspector's, drawing `body` for the plugin it is given. */
    const addTab = (id: string, order: number, label: PluginTab["label"], body: (h: LiveH, kind: PluginKind, plugin: PluginStatus) => Content) =>
      slots.add(PluginTabs, {
        id,
        order,
        label,
        component: view<{ readonly plugin: PluginStatus; readonly kind: PluginKind }>(`PluginTab:${id}`, (h, props) => body(h, props.kind, props.plugin)),
      });
    addTab(
      "plugins.overview",
      0,
      () => "Overview",
      (h, kind, target) => overview(h, inspector, kind, target),
    );
    addTab(
      "plugins.wiring",
      10,
      () => "Wiring",
      (h, kind, target) => wiring(h, inspector, kind, target),
    );
    addTab(
      "plugins.settings",
      20,
      (target) => (target.configFields?.length ? `Settings ${target.configFields.length}` : "Settings"),
      (h, kind, target) => settingsTab(h, inspector, kind, target),
    );
    addTab(
      "plugins.faults",
      30,
      (target) => (target.faults?.length ? `Faults ${target.faults.length}` : "Faults"),
      (h, _kind, target) => faults(h, target),
    );
    const reload = () =>
      run("reload", async () => {
        try {
          const result = await host.reload();
          const summary = describeReload(result);
          notify.toast({
            level: "info",
            message: result.deferred
              ? "Reloading config: the host restarts the plugins it changes, the transport among them, and this page reconnects"
              : summary === undefined
                ? "Config reloaded; nothing changed"
                : `Config reloaded: ${summary}`,
          });
        } catch (error) {
          notify.report(error, "Reload failed");
        }
      });

    const reloadConfig = plugin.action("reload config", reload);
    const failed = () => [...host.list(), ...webPlugins.list()].filter((candidate) => candidate.state === "failed").length;
    slots.add(SettingsSections, {
      id: SECTION,
      order: 90,
      title: "Plugins",
      icon: iconView("puzzle"),
      description: "Every plugin of the host and of this app, turned on or off, configured, and inspected.",
      badge: () => (failed() > 0 ? `${failed()} failed` : undefined),
      body: view("PluginsPage", (h) => PluginsInspector(h, { props: { inspector, filter, setFilter } })),
      actions: view("PluginsActions", (h) =>
        h.button
          .class("icon-button")
          .attrs({ "aria-label": "Reload config", "data-tip": "Reload config: re-read the config files and apply them" })
          .prop("disabled", changes.busy())
          .on("click", () => (reloadConfig(), undefined))
          .children(running("reload") ? Spinner(h) : RefreshIcon(h)),
      ),
    });
    // What the settings search finds; picking one opens it in the inspector.
    slots.add(SettingsGroups, {
      id: SECTION,
      section: SECTION,
      entries: () =>
        (["host", "web"] as const).flatMap((kind) =>
          services[kind].list().map((target) => ({
            text: `plugin ${kind === "web" ? "web app interface" : "host"} ${pluginText(target)}`,
            // Made with the status it shows: a status refreshed is a row drawn anew.
            view: view(`PluginResult:${kind}:${target.id}`, (h) =>
              h.button
                .class("setting-row inspector-result")
                .on("click", () => (settings.open(SECTION, { plugin: target.id, kind }), undefined))
                .children(
                  h.span.class(`state-dot state-${target.state}`),
                  h.span.class("plugin-id").children(target.id),
                  h.span.class("muted small").children(KERNEL_LABEL[kind]),
                  h.span.class("spacer"),
                  h.span.class(`status-pill state-${target.state}`).children(describeState(target)),
                ),
            ),
          })),
        ),
    });
    slots.add(Actions, {
      id: "plugins-page.open",
      order: 7,
      title: "Show plugins",
      category: "Host",
      keywords: ["status", "restart", "composition", "web app", "ui", "inspect"],
      icon: iconView("puzzle"),
      run: () => settings.open(SECTION),
    });
  },
});
