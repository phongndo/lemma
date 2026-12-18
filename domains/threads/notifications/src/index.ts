import { Actions } from "@lemma/actions";
import { Layers, holdWhileRead } from "@lemma/frame";
import { SettingsGroups, SettingsSections, Settings } from "@lemma/settings";
import { sessionTitle, Threads, ThreadWaits } from "@lemma/threads";
import { defineWebPlugin, effect, latest, memo, ref, ownSignal, Slots, untrack, view } from "@lemma/web";
import type { LiveH, WebPluginContext } from "@lemma/web";
import { radioGroupKey } from "@lemma/web/keys";
import { loadJson, save } from "@lemma/web/storage";
import { Workspace } from "@lemma/workspace/web";
import { AlertIcon, CheckIcon, iconView, QuestionIcon, SettingRow, Toggle, XIcon } from "@lemma/look";
import {
  CHANNELS,
  CORNERS,
  DEFAULT_PREFS,
  LOADING,
  SETTLE_MS,
  TOLD,
  badgeCount,
  countedTitle,
  readPrefs,
  staysUntilOver,
  stillTold,
  tellsBy,
  watched,
  withChannel,
  withNotice,
} from "./model.ts";
import type { Arrival, Channel, Corner, Notice, Prefs, Seen, Told, Watch } from "./model.ts";
import { chime } from "./sound.ts";
import styles from "./notifications.css?inline";

/** What the person chose, kept in this browser: each window decides how it tells them. */
const PREFS_KEY = "lemma.threads.notifications.prefs";
const SECTION = "notifications";
/** How long a notice of a turn's end shows (ms), while the pointer is not on it; one of a thread waiting stays until it is answered. */
const NOTICE_MS = 8000;
/** At most this many notices show; one more lets the oldest go. */
const AT_MOST = 3;
/** Sounds at most this often (ms): a burst of threads finishing chimes once. */
const SOUND_GAP = 1500;

/** The desktop app's bridge (`window.lemmaDesktop.attention`, `apps/desktop/src/preload.cjs`), in its window. */
const desktop = (window as Window & { lemmaDesktop?: { readonly attention?: { readonly setBadge: (count: number) => void; readonly focus: () => void } } })
  .lemmaDesktop?.attention;

const STATE_TITLES: Readonly<Record<Told, string>> = { waiting: "Waiting on you", failed: "Failed", done: "Done" };
const STATE_DETAILS: Readonly<Record<Told, string>> = {
  waiting: "An approval, or an answer to a question",
  failed: "A turn stopped on an error, or ran out of steps",
  done: "A turn finished while you were elsewhere",
};
const STATE_ICONS: Readonly<Record<Told, typeof CheckIcon>> = { waiting: QuestionIcon, failed: AlertIcon, done: CheckIcon };
const CHANNEL_TITLES: Readonly<Record<Channel, string>> = { notice: "In the app", system: "System", badge: "Badge", sound: "Sound" };
const CHANNEL_DETAILS: Readonly<Record<Channel, string>> = {
  notice: "a notice in a corner, while you look at this window",
  system: "a system notification, while you are in another window or app",
  badge: "a count on the app's icon and the page's title",
  sound: "a short chime",
};
const CORNER_TITLES: Readonly<Record<Corner, string>> = {
  "top-left": "Top left",
  "top-center": "Top center",
  "top-right": "Top right",
  "bottom-left": "Bottom left",
  "bottom-center": "Bottom center",
  "bottom-right": "Bottom right",
};

type Permission = NotificationPermission | "unsupported";
const permissionNow = (): Permission => (typeof Notification === "undefined" ? "unsupported" : Notification.permission);

/** The handle a notice keeps: its timers end with the plugin. */
type Handle = Pick<WebPluginContext<unknown>, "after">;

interface NoticeCardProps {
  readonly state: Told;
  readonly label: string;
  /** It stays until what it says is over (a thread waiting), rather than going after a while. */
  readonly staysUntilOver: boolean;
  readonly title: string;
  readonly project: string;
  readonly open: () => void;
  readonly dismiss: () => void;
}

/** A notice's card, its timer on `plugin`'s clock. */
const makeNoticeCard = (plugin: Handle) =>
  view<NoticeCardProps>("NoticeCard", (h, props, model) => {
    const now = latest(model, "props", props);
    return h.div
      .class("thread-notice")
      .attrs({ "data-state": props.state, role: props.state === "done" ? "status" : "alert" })
      .onMount(
        ref((element) => {
          let stop: (() => void) | undefined;
          /** A turn's end, or a sample, goes after a while, held while it is read (`holdWhileRead`); a thread waiting stays until it is answered. */
          const wait = (held: boolean) => {
            stop?.();
            stop = undefined;
            if (!now().staysUntilOver && !held) stop = plugin.after(NOTICE_MS, () => now().dismiss(), { name: "dismiss notice" });
          };
          const release = holdWhileRead(wait)(element);
          wait(false);
          return () => {
            release();
            stop?.();
          };
        }),
      )
      .children(
        h.button
          .class("thread-notice-open")
          .attr("type", "button")
          .on("click", () => (props.open(), undefined))
          .children(
            h.span.class("thread-notice-icon").children(STATE_ICONS[props.state](h)),
            h.span
              .class("thread-notice-text")
              .children(
                h.span.class("thread-notice-title", "tw:truncate").children(props.title),
                h.span
                  .class("thread-notice-detail", "tw:truncate")
                  .children(h.span.class("thread-notice-state").children(props.label), props.project === "" ? null : [" · ", props.project]),
              ),
          ),
        h.button
          .class("icon-button", "thread-notice-close")
          .attrs({ type: "button", "aria-label": "Dismiss", "data-tip": "Dismiss" })
          .on("click", () => (props.dismiss(), undefined))
          .children(XIcon(h)),
      );
  });

/** The grid of each state and each channel: whether that state reaches the person that way. */
const channelGrid = (h: LiveH, props: { readonly prefs: Prefs; readonly change: (state: Told, channel: Channel, on: boolean) => void }) =>
  h.div
    .class("notify-grid")
    .attrs({ role: "table", "aria-label": "How each state tells you" })
    .children(
      h.div
        .class("notify-grid-row", "notify-grid-head")
        .attr("role", "row")
        .children(
          h.span.class("notify-grid-corner").attr("role", "columnheader").children("Tell me when a thread is"),
          CHANNELS.map((channel) =>
            h.span
              .key(channel)
              .attrs({ role: "columnheader", "data-tip": `Its ${CHANNEL_DETAILS[channel]}` })
              .children(CHANNEL_TITLES[channel]),
          ),
        ),
      TOLD.map((state) =>
        h.div
          .key(state)
          .class("notify-grid-row")
          .attr("role", "row")
          .children(
            h.span
              .class("notify-grid-state")
              .attrs({ role: "rowheader", "data-state": state })
              .children(
                h.span.class("notify-grid-icon").children(STATE_ICONS[state](h)),
                h.span
                  .class("setting-text")
                  .children(h.span.class("setting-title").children(STATE_TITLES[state]), h.span.class("setting-desc").children(STATE_DETAILS[state])),
              ),
            CHANNELS.map((channel) =>
              h.span
                .key(channel)
                .class("notify-grid-cell")
                .attr("role", "cell")
                .children(
                  Toggle(h, {
                    label: `${STATE_TITLES[state]}: ${CHANNEL_DETAILS[channel]}`,
                    checked: tellsBy(props.prefs, state, channel),
                    onChange: (on) => props.change(state, channel, on),
                  }),
                ),
            ),
          ),
      ),
    );

/** Where notices stack, picked on a window in miniature: one Tab stop, whose arrow keys, Home, and End move the choice. */
const CornerPicker = view<{ readonly corner: Corner; readonly pick: (corner: Corner) => void }>("CornerPicker", (h, props, model) => {
  const now = latest(model, "props", props);
  return SettingRow(h, {
    title: "Where notices show",
    description: `${CORNER_TITLES[props.corner]} of the window.`,
    children: h.div
      .class("notify-corners")
      .attrs({ role: "radiogroup", "aria-label": "Where notices show" })
      // The arrow keys' default (scrolling) is kept from the page only for a key that moves the choice.
      .onMount(
        ref<HTMLDivElement>((group) => {
          const keydown = (event: KeyboardEvent) => {
            const next = radioGroupKey(event as KeyboardEvent & { readonly currentTarget: Element }, CORNERS.indexOf(now().corner));
            if (next !== undefined) now().pick(CORNERS[next]!);
          };
          group.addEventListener("keydown", keydown);
          return () => group.removeEventListener("keydown", keydown);
        }),
      )
      .children(
        CORNERS.map((corner) =>
          h.button
            .key(corner)
            .class("notify-corner")
            .attrs({
              type: "button",
              role: "radio",
              "data-corner": corner,
              "aria-checked": String(props.corner === corner),
              tabindex: props.corner === corner ? "0" : "-1",
              "aria-label": CORNER_TITLES[corner],
              "data-tip": CORNER_TITLES[corner],
            })
            .on("click", () => (props.pick(corner), undefined))
            .children(props.corner === corner ? CheckIcon(h) : null),
        ),
      ),
  });
});

/** Whether this browser shows system notifications, asking it once, and a test of every channel. */
const systemRow = (h: LiveH, props: { readonly permission: Permission; readonly ask: () => void; readonly test: () => void }) => {
  const description = () => {
    switch (props.permission) {
      case "granted":
        return "Allowed in this browser.";
      case "denied":
        return "Blocked in this browser's settings for this site. Allow notifications there to get them.";
      case "default":
        return "This browser asks before showing them.";
      case "unsupported":
        return "This browser cannot show them.";
    }
  };
  return SettingRow(h, {
    title: "System notifications",
    description: description(),
    children: [
      props.permission === "default"
        ? h.button
            .class("button", "small")
            .attr("type", "button")
            .on("click", () => (props.ask(), undefined))
            .children("Allow")
        : null,
      h.button
        .class("button", "small")
        .attr("type", "button")
        .on("click", () => (props.test(), undefined))
        .children("Try it"),
    ],
  });
};

/**
 * How a thread tells the person it needs them, as `Threads.attention` has it: it waits on them, or a turn failed or
 * finished while they were elsewhere. Each state reaches them by the channels they choose in Settings › Notifications:
 * a notice in a corner of the app while they look at the window, a system notification while they are in another, a
 * count on the app's icon and the page's title, a chime. The thread they are looking at tells nothing, nor does an
 * agent's finished turn, which its thread goes on with.
 */
export default defineWebPlugin({
  id: "threads.notifications",
  styles,
  requires: { threads: Threads, slots: Slots, workspace: Workspace, settings: Settings },
  setup: ({ threads, slots, workspace, settings }, plugin) => {
    const loadPrefs = () => readPrefs(loadJson<unknown>(PREFS_KEY, DEFAULT_PREFS, (value): value is unknown => value !== null));
    const [prefs, setPrefsRaw] = ownSignal<Prefs>(loadPrefs());
    const setPrefs = (next: Prefs) => {
      setPrefsRaw(next);
      save(PREFS_KEY, JSON.stringify(next));
    };
    plugin.listen(window, "storage", (event) => {
      if (event.key === PREFS_KEY) setPrefsRaw(loadPrefs());
    });
    const [permission, setPermission] = ownSignal<Permission>(permissionNow());

    /** The person is looking at this window: the page shows, and its window has focus. */
    const looking = () => document.visibilityState === "visible" && document.hasFocus();
    const [attending, setAttending] = ownSignal(looking());
    const lookAgain = () => {
      setAttending(looking());
      setPermission(permissionNow());
    };
    plugin.listen(document, "visibilitychange", lookAgain);
    plugin.listen(window, "focus", lookAgain);
    plugin.listen(window, "blur", lookAgain);

    const byId = memo(() => new Map(threads.list().map((session) => [session.id, session])));
    const isAgent = (id: string) => byId().get(id)?.parent !== undefined;
    const projectOf = (id: string) => {
      const session = byId().get(id);
      return session === undefined || workspace.isStandalone(session.cwd) ? "" : workspace.projectName(session.cwd);
    };
    const titleOf = (id: string) => {
      const session = byId().get(id);
      return session === undefined ? "A thread" : sessionTitle(session);
    };
    const open = (id: string) => {
      desktop?.focus();
      window.focus();
      void threads.select(id);
    };

    // ---------------------------------------------------------------- notices

    const [notices, setNotices] = ownSignal<readonly Notice[]>([]);
    let noticeId = 0;
    const dismiss = (id: number) => setNotices(untrack(notices).filter((notice) => notice.id !== id));
    const notice = (arrival: Arrival) => setNotices(withNotice(untrack(notices), { _tag: "Thread", id: ++noticeId, arrival }, AT_MOST));
    // A thread's notice goes once what it says is over: the thread answered, seen, or shown to the person looking.
    effect(() => {
      const kept = stillTold(untrack(notices), threads.attention(), attending() ? threads.activeId() : undefined);
      if (kept.length !== untrack(notices).length) setNotices(kept);
    });

    // ---------------------------------------------------------------- system notifications

    const shownSystem = new Map<string, Notification>();
    const closeSystem = (id: string) => {
      shownSystem.get(id)?.close();
      shownSystem.delete(id);
    };
    plugin.onCleanup(() => {
      for (const id of shownSystem.keys()) closeSystem(id);
    });
    const tellSystem = (arrival: Arrival, silent: boolean) => {
      if (permissionNow() !== "granted") return;
      closeSystem(arrival.sessionId);
      const project = projectOf(arrival.sessionId);
      try {
        const note = new Notification(titleOf(arrival.sessionId), {
          body: project === "" ? arrival.label : `${arrival.label} · ${project}`,
          tag: `lemma-thread-${arrival.sessionId}`,
          silent,
        });
        note.onclick = () => {
          open(arrival.sessionId);
          closeSystem(arrival.sessionId);
        };
        note.onclose = () => {
          if (shownSystem.get(arrival.sessionId) === note) shownSystem.delete(arrival.sessionId);
        };
        shownSystem.set(arrival.sessionId, note);
      } catch {
        // A browser that only shows them from a service worker (Chrome on Android): the badge and the sidebar still say.
      }
    };
    // What the person has seen, or is over, takes its system notification with it.
    effect(() => {
      const now = threads.attention();
      for (const id of shownSystem.keys()) if (now.get(id) === undefined || now.get(id)?.state === "working") closeSystem(id);
    });

    // ---------------------------------------------------------------- sound

    let audio: AudioContext | undefined;
    let soundedAt = 0;
    const sound = (state: Told) => {
      const now = Date.now();
      if (now - soundedAt < SOUND_GAP || typeof AudioContext === "undefined") return;
      soundedAt = now;
      try {
        audio ??= new AudioContext();
        chime(audio, state);
      } catch {
        // No sound here (an embedded view refusing audio): the other channels still tell.
      }
    };
    plugin.onCleanup(() => void audio?.close().catch(() => {}));

    // ---------------------------------------------------------------- telling

    const tell = (arrival: Arrival) => {
      const chosen = prefs();
      const sounds = tellsBy(chosen, arrival.state, "sound");
      if (attending()) {
        if (tellsBy(chosen, arrival.state, "notice")) notice(arrival);
      } else if (tellsBy(chosen, arrival.state, "system")) tellSystem(arrival, sounds);
      if (sounds) sound(arrival.state);
    };
    /** What was so before this page (a reload) arrives as the list and the waits load, and tells nothing (`Watch`). */
    let watch: Watch = LOADING;
    /** Set when the watch has settled `SETTLE_MS`: nothing else it reads need change then. */
    const [overdue, setOverdue] = ownSignal(false);
    let stopSettling = () => {};
    effect(() => {
      const seen: Seen = {
        attention: threads.attention(),
        listed: threads.loaded(),
        heard: slots.list(ThreadWaits).every((wait) => wait.loaded === undefined || wait.loaded()),
        overdue: overdue(),
      };
      untrack(() => {
        const shown = attending() ? threads.activeId() : undefined;
        const next = watched(watch, seen, (id, state) => id === shown || (state !== "waiting" && isAgent(id)));
        if (watch._tag !== "Settling" && next.watch._tag === "Settling") stopSettling = plugin.after(SETTLE_MS, () => setOverdue(true));
        if (watch._tag === "Settling" && next.watch._tag !== "Settling") stopSettling();
        watch = next.watch;
        for (const arrival of next.arrived) tell(arrival);
      });
    });

    // ---------------------------------------------------------------- badge

    const count = memo(() => badgeCount(threads.attention(), prefs(), isAgent));
    const title = document.title.replace(/^\(\d+\) /, "");
    effect(() => {
      const n = count();
      desktop?.setBadge(n);
      document.title = countedTitle(title, n);
      const navigatorBadge = navigator as Navigator & { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
      void (n > 0 ? navigatorBadge.setAppBadge?.(n) : navigatorBadge.clearAppBadge?.())?.catch(() => {});
    });
    plugin.onCleanup(() => {
      desktop?.setBadge(0);
      document.title = title;
      void (navigator as Navigator & { clearAppBadge?: () => Promise<void> }).clearAppBadge?.()?.catch(() => {});
    });

    // ---------------------------------------------------------------- view

    // After the toasts (100), so at the top right they stack under them (`Layers`).
    const NoticeCard = makeNoticeCard(plugin);
    slots.add(Layers, {
      id: "thread-notices",
      order: 110,
      component: view("ThreadNotices", (h) =>
        h.div
          .class("thread-notices")
          .attrs({ "data-corner": prefs().corner, "aria-live": "polite" })
          .children(
            (prefs().corner.startsWith("bottom") ? notices() : [...notices()].reverse()).map((item) =>
              NoticeCard(h, {
                key: String(item.id),
                props:
                  item._tag === "Sample"
                    ? { ...item, staysUntilOver: false, open: () => dismiss(item.id), dismiss: () => dismiss(item.id) }
                    : {
                        state: item.arrival.state,
                        label: item.arrival.label,
                        staysUntilOver: staysUntilOver(item),
                        // A thread's words as they change: a new thread is named as its first turn ends.
                        title: titleOf(item.arrival.sessionId),
                        project: projectOf(item.arrival.sessionId),
                        open: () => {
                          dismiss(item.id);
                          open(item.arrival.sessionId);
                        },
                        dismiss: () => dismiss(item.id),
                      },
              }),
            ),
          ),
      ),
    });

    const ask = plugin.action("ask for notifications", async () => {
      if (typeof Notification === "undefined") return;
      setPermission(await Notification.requestPermission());
    });
    /**
     * Each channel at once, as a thread waiting on the person would tell them: a sample, which is no thread's, so it
     * opens none, and goes after a while.
     */
    const test = () => {
      setNotices(
        withNotice(
          untrack(notices),
          { _tag: "Sample", id: ++noticeId, state: "waiting", label: "Needs approval", title: "A thread waiting on you", project: "Lemma" },
          AT_MOST,
        ),
      );
      if (permissionNow() === "granted")
        try {
          new Notification("A thread waiting on you", { body: "Needs approval · Lemma", tag: "lemma-thread-test", silent: true });
        } catch {
          // Shown in the app only.
        }
      sound("waiting");
    };

    const channelRows = [
      {
        text: "notifications tell waiting failed done approval notice system badge sound chime dock count",
        view: view("NotificationChannels", (h) =>
          channelGrid(h, { prefs: prefs(), change: (state, channel, on) => setPrefs(withChannel(prefs(), state, channel, on)) }),
        ),
      },
    ];
    const systemRows = [
      {
        text: "system notifications permission allow browser desktop test try",
        view: view("NotificationSystem", (h) => systemRow(h, { permission: permission(), ask, test })),
      },
    ];
    const noticeRows = [
      {
        text: "notices position corner where in the app",
        view: view("NotificationCorner", (h) => CornerPicker(h, { props: { corner: prefs().corner, pick: (corner) => setPrefs({ ...prefs(), corner }) } })),
      },
    ];
    slots.add(SettingsSections, {
      id: SECTION,
      order: 18,
      title: "Notifications",
      icon: iconView("bell"),
      description: "How a thread tells you it waits on you, failed, or finished while you were elsewhere. Kept in this browser.",
    });
    slots.add(SettingsGroups, { id: "notifications.channels", order: 10, section: SECTION, entries: () => channelRows });
    slots.add(SettingsGroups, { id: "notifications.system", order: 20, section: SECTION, title: "System", entries: () => systemRows });
    slots.add(SettingsGroups, { id: "notifications.notices", order: 30, section: SECTION, title: "In the app", entries: () => noticeRows });
    slots.add(Actions, {
      id: "notifications.open",
      order: 13,
      title: "Notifications",
      category: "Settings",
      keywords: ["alerts", "sound", "badge", "dock", "system notifications", "notices"],
      icon: iconView("bell"),
      run: () => settings.open(SECTION),
    });
  },
});
