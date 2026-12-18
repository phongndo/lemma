import { ThinkingLevel } from "@lemma/llm";
import { Models } from "@lemma/llm/web";
import { ThreadCard, Threads, ThreadStart, TurnOptionSources } from "@lemma/threads";
import { CheckIcon, ChevronDownIcon, Popover, SettingRow, SlidersIcon } from "@lemma/look";
import { SectionIds, SettingsGroups } from "@lemma/settings";
import type { SettingsEntry } from "@lemma/settings";
import { Client, Slots, defineWebPlugin, effect, memo, on, ownSignal, view } from "@lemma/web";
import type { LiveH } from "@lemma/web";
import { load, save } from "@lemma/web/storage";
import { ModeChannels, MODES_PLUGIN, offeredFor } from "@lemma/agent";
import type { ModeInfo } from "@lemma/agent";
import { createLoads } from "@lemma/web/ops";
import { firstMode, RENAMED } from "./mode.ts";
import styles from "./web.css?inline";

/** The mode a new thread starts with, kept in this browser. */
const NEXT_KEY = "lemma.modes.next";

/** A mode's name as the picker shows it: `work` is Work. */
const titled = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** What the host lists for a directory: its modes, and which is the default. */
type ModeList = typeof ModeChannels.list.success.Type;

const isThinking = (value: string | undefined): value is ThinkingLevel => value !== undefined && (ThinkingLevel.literals as readonly string[]).includes(value);

/**
 * The mode picker, before the model picker. A mode is chosen for a new thread, sent with its
 * first prompt (`TurnOptionSources`), and kept from then on, as the host keeps it: an open thread shows its mode, which
 * no longer picks. A new thread starts with this browser's last pick, else the host's default. Picking one picks its
 * model and reasoning too, which the model picker then shows and can change.
 */
export default defineWebPlugin({
  id: MODES_PLUGIN,
  styles,
  requires: { client: Client, threads: Threads, models: Models, slots: Slots },
  setup: ({ client, threads, models, slots }, plugin) => {
    const [next, setNext] = ownSignal<string | undefined>(load(NEXT_KEY));

    // The host's modes for each directory, filed under the one asked about, so a late answer for one directory never
    // shows for another. A directory asked about again shows what it had meanwhile; one whose list failed shows none,
    // and names no default, which leaves the choice to the host.
    const lists = createLoads<string, ModeList>();
    const cwd = memo(() => threads.active()?.cwd ?? threads.pendingCwd());
    /** The key a directory's list is filed under: none is the host's own directory. */
    const keyOf = (dir: string | undefined) => dir ?? "";
    effect(
      on(cwd, (dir) => {
        void lists.load(keyOf(dir), (signal) => client.channel.call(ModeChannels.list, dir === undefined ? {} : { cwd: dir }, { signal })).catch(() => {});
      }),
    );
    const shown = () => lists.value(keyOf(cwd()));
    /** Every mode the host lists for the directory; the menu offers those for threads (`offeredFor`). */
    const all = (): readonly ModeInfo[] => shown()?.modes ?? [];
    const modes = memo(() => all().filter((mode) => offeredFor(mode, "thread")));
    const fallback = () => shown()?.default;

    /** The modes as the menu lists them: the default first, then the rest as the host sorts them. */
    const ordered = memo(() => [...modes()].sort((a, b) => Number(b.name === fallback()) - Number(a.name === fallback())));
    // An agent's thread has a mode offered to agents only (`explore`): it is the host's still, and named as one.
    const listed = (name: string) => all().some((mode) => mode.name === name);
    /** The mode a new thread starts with: this browser's pick while the host still offers it, else the default. */
    const forNew = () => {
      const name = next();
      return name !== undefined && (modes().length === 0 || modes().some((mode) => mode.name === name)) ? name : fallback();
    };
    /** The open thread's mode once its first turn has logged it (a bundled one since renamed is its successor, as the host has it). */
    const thread = () => {
      const first = firstMode(threads.branch());
      if (first === undefined) return undefined;
      const name = first.name ?? fallback();
      return name === undefined || listed(name) || RENAMED[name] === undefined ? name : RENAMED[name];
    };
    const describe = (name: string | undefined) => all().find((mode) => mode.name === name)?.description;

    /** Gives `mode` to the next new thread, with its model and reasoning. */
    const pick = (mode: ModeInfo) => {
      setNext(mode.name);
      save(NEXT_KEY, mode.name);
      if (mode.model !== undefined) models.choose(mode.model);
      if (isThinking(mode.thinking)) models.chooseThinking(mode.thinking);
    };

    /** The modes, each named over what it is for, `current` checked. */
    const ModeMenu = (
      h: LiveH,
      props: {
        readonly current: string | undefined;
        readonly onPick: (mode: ModeInfo) => void;
        readonly placement: "bottom" | "bottom-end";
        readonly triggerClass: string;
      },
    ) =>
      Popover(h, {
        label: "Mode",
        tip: describe(props.current) ?? "What the agent is set up to do in a new thread",
        triggerClass: props.triggerClass,
        menuClass: "agent-mode-menu",
        placement: props.placement,
        trigger: [h.span.class("picker-label").children(props.current === undefined ? "Mode" : titled(props.current)), ChevronDownIcon(h)],
        children: (h, close) =>
          ordered().map((mode) =>
            h.button
              .key(mode.name)
              .class("menu-item agent-mode-item")
              .attrs({ role: "menuitemradio", "aria-checked": String(props.current === mode.name) })
              .on("click", () => {
                props.onPick(mode);
                close();
                return undefined;
              })
              .children(
                h.span
                  .class("agent-mode-text")
                  .children(
                    h.span
                      .class("agent-mode-name")
                      .children(titled(mode.name), mode.source !== "bundled" ? h.span.class("muted").children(` · ${mode.source}`) : null),
                    mode.description ? h.span.class("agent-mode-description").children(mode.description) : null,
                  ),
                h.span.class("menu-check").children(props.current === mode.name ? CheckIcon(h) : null),
              ),
          ),
      });

    // Only a new thread's first prompt names a mode: a thread's own is in its log, which the host keeps to.
    plugin.onCleanup(slots.add(TurnOptionSources, { id: MODES_PLUGIN, value: (sessionId) => (sessionId === undefined ? forNew() : undefined) }));
    // An open thread's mode, kept since its first prompt: the thread card's first row, unless it is the default, which goes
    // without saying.
    plugin.onCleanup(
      slots.add(ThreadCard, {
        id: "mode",
        order: 0,
        group: "thread",
        component: view("ModeRow", (h) => {
          const name = modes().length > 0 && thread() !== fallback() ? thread() : undefined;
          if (!name) return null;
          return h.div
            .class("menu-item")
            .attr("data-tip", `${describe(name) ?? `${titled(name)} mode`}. Kept for this thread: start a new one for another mode.`)
            .children(h.span.class("menu-check").children(SlidersIcon(h)), h.span.class("menu-label").children(`${titled(name)} mode`));
        }),
      }),
    );
    // A new thread picks its mode first on its start line, before where it works.
    plugin.onCleanup(
      slots.add(ThreadStart, {
        id: "mode",
        order: -10,
        component: view("ModeStart", (h) =>
          modes().length > 0
            ? [
                ModeMenu(h, { current: forNew(), placement: "bottom", onPick: pick, triggerClass: "agent-mode-chip" }),
                h.span.class("agent-mode-sep").attr("aria-hidden", "true").children("·"),
              ]
            : null,
        ),
      }),
    );
    // The mode a new thread starts with, first among General's settings for new threads. The row made once, so the
    // modes changing (which `entries` reads) leaves it drawn, with its menu open if it was.
    const row: SettingsEntry = {
      get text() {
        return `Mode agent role system prompt ${modes()
          .map((mode) => mode.name)
          .join(" ")}`;
      },
      view: view("ModeSetting", (h) =>
        SettingRow(h, {
          title: "Mode",
          description:
            describe(forNew()) ?? "What a new thread's agent is set up to do: its guidance, and the tools it keeps. Picking one picks its model too.",
          children: ModeMenu(h, { current: forNew(), placement: "bottom-end", onPick: pick, triggerClass: "select-chip" }),
        }),
      ),
    };
    plugin.onCleanup(
      slots.add(SettingsGroups, {
        id: "modes",
        order: -10,
        section: SectionIds.general,
        title: "New threads",
        entries: () => (modes().length === 0 ? [] : [row]),
      }),
    );
  },
});
