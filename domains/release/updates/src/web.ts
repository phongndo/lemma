import { CliChannels } from "@lemma/cli";
import { Layers } from "@lemma/frame";
import { Dialog, SettingRow, Spinner, Toggle, iconView } from "@lemma/look";
import { INSTALLER_TITLES, ReleaseChannels } from "@lemma/release";
import type { Channel, ReleaseStatus } from "@lemma/release";
import { SettingsGroups, SettingsSections, configSetting } from "@lemma/settings";
import type { SettingsEntry } from "@lemma/settings";
import { Client, HostPlugins, Notify, Slots, defineWebPlugin, memo, ownSignal, view } from "@lemma/web";
import type { LiveH } from "@lemma/web";

const SECTION = "about";
/** How often the page asks the host what its last check found. */
const REFRESH_MS = 10 * 60_000;
/** How long the page waits for the host to come back on the new release before saying so, and how often it looks. */
const BACK_MS = 3 * 60_000;
const LOOK_MS = 1_000;

type Restart = { readonly outcome: "back" } | { readonly outcome: "failed"; readonly why: string } | { readonly outcome: "late" };

/** Where a commit is, on the repository releases come from. */
const commitUrl = (commit: string) => `https://github.com/phongndo/lemma/commit/${commit}`;

const when = (iso: string | undefined) => (iso === undefined ? undefined : new Date(iso).toLocaleString());

/** What following each channel brings, or none. */
const CHANNEL_MEANS: Record<Channel | "none", string> = {
  stable: "Releases that held up as nightlies, then were promoted.",
  nightly: "Each night's build of main.",
  none: "Installed by version, it stays on that version.",
};

/**
 * Where updating is: asked, under way on the host, waiting for the host to come back on the new release, or, the
 * desktop app replaced (Homebrew's cask), waiting for it to be reopened.
 */
type Updating =
  | { readonly step: "confirm"; readonly cutOff: readonly string[] }
  | { readonly step: "installing" }
  | { readonly step: "restarting"; readonly version: string }
  | { readonly step: "reopen"; readonly version: string };

/** The desktop app's bridge (`apps/desktop/src/preload.cjs`), in its window: `relaunch` quits the app and opens it again. */
const desktop = (window as Window & { lemmaDesktop?: { readonly relaunch?: () => Promise<void> } }).lemmaDesktop;

/**
 * The web half of `release.updates`: Settings › About, what this Lemma is and whether a newer release is out, with a
 * badge when one is, its Update button, and its check's switch.
 */
export default defineWebPlugin({
  id: "release.updates",
  requires: { slots: Slots, client: Client, notify: Notify, host: HostPlugins },
  setup: ({ slots, client, notify, host }, plugin) => {
    const [status, setStatus] = ownSignal<ReleaseStatus | undefined>(undefined);
    const [updating, setUpdating] = ownSignal<Updating | undefined>(undefined);
    const [checking, setChecking] = ownSignal(false);
    const checks = configSetting<boolean>(host, notify, plugin.id, "check");

    // The status is asked for on each connection and every so often, and a check here answers with one too. Each ask
    // takes a turn, and its answer applies only if none was asked after it. None is asked while a check runs: the
    // host's last check is then the one before it, which would put back what the check is about to replace.
    let turn = 0;
    const load = () => {
      if (checking()) return Promise.resolve();
      const mine = ++turn;
      return client.channel.call(ReleaseChannels.status, undefined).then(
        (found) => {
          if (mine === turn) setStatus(found);
        },
        () => {
          // A host without the host half: the section says nothing it cannot know.
        },
      );
    };
    plugin.onCleanup(client.onConnect(plugin.action("load the release's status", load)));
    plugin.every(REFRESH_MS, load);

    /** Asks now whether a newer release is out, once at a time; a failure it reports. */
    const checkNow = async () => {
      if (checking()) return;
      const mine = ++turn;
      setChecking(true);
      try {
        const found = await client.channel.call(ReleaseChannels.check, undefined);
        if (mine === turn) setStatus(found);
      } catch (error) {
        notify.report(error, "Could not check for updates");
      } finally {
        setChecking(false);
      }
    };

    /** What restarting the host would cut off, as `lemma stop` asks; nothing said when it cannot say. */
    const ask = async () => {
      const work = await client.channel.call(CliChannels.inProgress, {}).catch(() => []);
      setUpdating({ step: "confirm", cutOff: work.flatMap((report) => report.items) });
    };

    /**
     * Where the restart onto `version` is. `back`: the page is connected to a host running it, or its connection
     * dropped and the page's own address answers again, over plain HTTP, so a new host on another RPC protocol, which
     * this page's client cannot talk to, counts too. `failed`: the old host, still answering, says its restart failed,
     * and why. `late`: neither, after `BACK_MS`.
     */
    const restarted = (version: string) =>
      new Promise<Restart>((resolve) => {
        const deadline = Date.now() + BACK_MS;
        let dropped = false;
        const look = async (): Promise<void> => {
          if (Date.now() > deadline) return resolve({ outcome: "late" });
          if (!dropped && client.connected()) {
            const now = await client.channel.call(ReleaseChannels.status, undefined).catch(() => undefined);
            if (now?.build.version === version) return resolve({ outcome: "back" });
            if (now?.restartError !== undefined) return resolve({ outcome: "failed", why: now.restartError });
          } else {
            dropped = true;
            const up = await fetch(`${window.location.origin}/`, { cache: "no-store" }).then(
              (response) => response.ok,
              () => false,
            );
            if (up) return resolve({ outcome: "back" });
          }
          plugin.after(LOOK_MS, look);
        };
        plugin.after(LOOK_MS, look);
      });

    const update = async () => {
      setUpdating({ step: "installing" });
      try {
        const result = await client.channel.call(ReleaseChannels.update, {});
        if (result.reopen === true) return void setUpdating({ step: "reopen", version: result.version });
        if (!result.restarting) {
          setUpdating(undefined);
          notify.toast({ level: "info", message: `Lemma ${result.version} is installed already` });
          return void load();
        }
        setUpdating({ step: "restarting", version: result.version });
        // The page the new host serves is the new release's: load it once the host is back.
        const restart = await restarted(result.version);
        if (restart.outcome === "back") return window.location.reload();
        setUpdating(undefined);
        void load();
        const log = `${client.info()?.home ?? "~/.lemma"}/logs/restart.log`;
        notify.toast({
          level: "error",
          message:
            restart.outcome === "failed"
              ? `Lemma ${result.version} is installed, but the host did not restart on it: ${restart.why}`
              : `The host did not come back on Lemma ${result.version}: ${log} and lemma logs say why`,
        });
      } catch (error) {
        setUpdating(undefined);
        notify.report(error, "Could not update Lemma");
      }
    };

    /** Whether updating replaces the desktop app this page is in (Homebrew's cask), which runs the release once reopened. */
    const replacesApp = () => status()?.build.installer === "homebrew-cask" && desktop !== undefined;
    /** How the host installs the release: with the package manager that installed this one, or the installer. */
    const installing = () => {
      const installer = status()?.build.installer;
      return installer === undefined || installer === "script" ? "" : ` with ${INSTALLER_TITLES[installer]}`;
    };

    /**
     * While updating: what it cuts off, asked first; then what it is doing, until the page reloads on the new release,
     * or the desktop app, replaced, is reopened.
     */
    const updateNow = plugin.action("update Lemma", update);
    const reopen = plugin.action("reopen Lemma", () => desktop?.relaunch?.());
    const askFirst = plugin.action("ask what updating cuts off", ask);
    const checkAction = plugin.action("check for updates", checkNow);

    const UpdateDialog = (h: LiveH, step: Updating) => {
      const close = () => void setUpdating(undefined);
      return Dialog(h, {
        title: step.step === "reopen" ? `Lemma ${step.version} is installed` : `Update to Lemma ${status()?.newest ?? ""}`,
        closeOnBackdrop: false,
        onClose: step.step === "confirm" || step.step === "reopen" ? close : undefined,
        footer:
          step.step === "confirm"
            ? [
                h.button
                  .attr("type", "button")
                  .class("button")
                  .on("click", () => (close(), undefined))
                  .children("Cancel"),
                h.button
                  .attrs({ type: "button", "data-autofocus": "" })
                  .class("button button-primary")
                  .on("click", () => (updateNow(), undefined))
                  .children(replacesApp() ? "Update" : "Update and restart"),
              ]
            : step.step === "reopen"
              ? [
                  h.button
                    .attr("type", "button")
                    .class("button")
                    .on("click", () => (close(), undefined))
                    .children("Later"),
                  desktop?.relaunch === undefined
                    ? null
                    : h.button
                        .attrs({ type: "button", "data-autofocus": "" })
                        .class("button button-primary")
                        .on("click", () => (reopen(), undefined))
                        .children("Reopen Lemma"),
                ]
              : [],
        children:
          step.step === "confirm"
            ? [
                h.p(
                  replacesApp()
                    ? "Homebrew installs the release, replacing the app, which runs it once you reopen it."
                    : `The host installs the release${installing()}, then restarts on it, and this page reloads once it is back.`,
                ),
                ...(step.cutOff.length > 0
                  ? [
                      h.p("Restarting cuts off what is running; turns resume once it is back:"),
                      h.ul(step.cutOff.map((item, index) => h.li.key(`${index}`).children(item))),
                    ]
                  : []),
              ]
            : step.step === "reopen"
              ? h.p("Homebrew replaced the app. It runs the new release once you quit and reopen it: what is running is cut off, and turns resume.")
              : h.p(Spinner(h), ` ${step.step === "restarting" ? `Restarting the host on Lemma ${step.version}…` : `Installing${installing()}…`}`),
      });
    };

    // Over whatever shows, so it stays while the host restarts under the page.
    slots.add(Layers, {
      id: "release.update",
      order: 40,
      component: view("UpdateLayer", (h) => {
        const step = updating();
        return step === undefined ? null : UpdateDialog(h, step);
      }),
    });

    slots.add(SettingsSections, {
      id: SECTION,
      order: 95,
      title: "About",
      icon: iconView("question"),
      description: "Which Lemma this is, and whether a newer release is out.",
      badge: () => (status()?.newer ? "Update" : undefined),
      badgeTone: "info",
    });

    /** A row's value, every row's alike: a path wraps anywhere rather than run off a narrow page. */
    const valueClass = "tw:min-w-0 tw:break-all tw:text-right tw:text-sm tw:text-text-2";
    const row = (text: string, title: () => string, value: () => string | undefined, description?: () => string | undefined): SettingsEntry => ({
      text,
      view: view("AboutRow", (h) =>
        SettingRow(h, { title: title(), description: description?.(), children: h.span.class(valueClass).children(value() ?? "") }),
      ),
    });

    // The rows made once, reading the status as it changes, so a check for updates (which changes it) leaves them drawn,
    // with focus where it was (`SettingsGroup.entries`). They show while there is a status; one leaving reads the last.
    let last: ReleaseStatus | undefined;
    const known = memo(() => (last = status() ?? last));
    const now = () => known()!;
    const build = () => now().build;
    const about: SettingsEntry[] = [
      {
        text: "Lemma version release update newest channel",
        view: view("VersionRow", (h) =>
          SettingRow(h, {
            title: `Lemma ${build().version}`,
            description:
              build().kind === "checkout"
                ? "A checkout, as developers run Lemma: it updates with git."
                : build().installer === undefined
                  ? "Installed by neither the installer nor a package manager, so Lemma cannot replace it."
                  : !now().updatable
                    ? `${now().newer ? `Lemma ${now().newest} is out on the ${now().channel} channel. ` : ""}Installed with ${INSTALLER_TITLES[build().installer!]}, it updates as: ${build().update}.`
                    : now().channel === undefined
                      ? "Installed by version: it follows no channel."
                      : now().newer
                        ? `Lemma ${now().newest} is out on the ${now().channel} channel.`
                        : now().newest === undefined
                          ? `On the ${now().channel} channel.`
                          : `No newer release is out on the ${now().channel} channel.`,
            children: !(now().updatable && now().channel !== undefined)
              ? null
              : now().newer
                ? h.button
                    .attr("type", "button")
                    .class("button small button-primary")
                    .on("click", () => (askFirst(), undefined))
                    .children(`Update to Lemma ${now().newest ?? ""}`)
                : h.button
                    .attr("type", "button")
                    .class("button small")
                    .disabled(checking())
                    .on("click", () => (checkAction(), undefined))
                    .children(checking() ? "Checking for updates…" : "Check for updates"),
          }),
        ),
      },
      {
        text: "commit built",
        view: view("BuiltRow", (h) => {
          const commit = build().commit;
          return SettingRow(h, {
            title: "Built",
            description: when(build().built) ?? (build().kind === "checkout" ? "From this checkout" : undefined),
            children: commit
              ? // Its text ends where the other rows' values do, its padding past them.
                h.a
                  .class("button small tw:-mr-2 tw:text-sm")
                  .attrs({ href: commitUrl(commit), target: "_blank", rel: "noreferrer" })
                  .children(commit.slice(0, 12))
              : h.span.class(valueClass).children("Unknown"),
          });
        }),
      },
      row(
        "installed where path root link homebrew mise npm nix",
        () => (build().kind === "checkout" ? "Checkout" : "Installed"),
        () => build().root,
        () =>
          [build().installer && `With ${INSTALLER_TITLES[build().installer!]}`, build().link && `linked from ${build().link}`].filter(Boolean).join(", ") ||
          undefined,
      ),
      row(
        "node.js runtime",
        () => "Node.js",
        () => build().node,
      ),
    ];
    const checkRow: SettingsEntry = {
      text: "Check for updates automatically newer release notice",
      view: view("CheckRow", (h) =>
        SettingRow(h, {
          title: "Check automatically",
          description: `Ask every few hours whether a newer release is out on the ${now().channel} channel.${now().error === undefined ? "" : ` The last check failed: ${now().error}`}`,
          children: Toggle(h, { label: "Check for updates automatically", checked: checks.value() ?? true, onChange: (on) => checks.set(on) }),
        }),
      ),
    };
    const channelRow = row(
      "channel stable nightly pinned switch",
      () => "Channel",
      () => now().channel ?? "None",
      () =>
        `${CHANNEL_MEANS[now().channel ?? "none"]} ${
          build().installer === "script"
            ? "Updating from a terminal can switch it."
            : `${INSTALLER_TITLES[build().installer!]} installs stable releases; the nightly channel comes from the installer.`
        }`,
    );

    slots.add(SettingsGroups, {
      id: "release.about",
      section: SECTION,
      title: "Lemma",
      entries: () => (status() === undefined ? [] : about),
    });

    slots.add(SettingsGroups, {
      id: "release.updates",
      section: SECTION,
      title: "Updates",
      entries: () => {
        const current = status();
        // A checkout updates with git, and a release nothing installed follows no channel.
        if (current === undefined || current.build.kind === "checkout" || current.build.installer === undefined) return [];
        // Pinned, it follows no channel: there is nothing to check for.
        return current.channel === undefined ? [channelRow] : [checkRow, channelRow];
      },
    });
  },
});
