import { bindingOf, formatKeys } from "@lemma/web/keys";
import { KEYMAP_PLUGIN, bindingRows, conflicts, defaultKeys, formatBindings, keysFor, labelOf, overridesFrom, withOverride, Actions } from "@lemma/actions";
import type { KeyOverrides, Action } from "@lemma/actions";
import { matchesQuery } from "@lemma/web/match";
import { SectionIds, Settings, SettingsGroups, SettingsSections } from "@lemma/settings";
import type { SettingsEntry, SettingsGroup } from "@lemma/settings";
import {
  Contained,
  currentOwner,
  defineWebPlugin,
  effect,
  fieldText,
  get,
  latest,
  local,
  memo,
  Notify,
  ref,
  runWithOwner,
  set,
  signal,
  Slots,
  textValue,
  view,
  WebPlugins,
} from "@lemma/web";
import type { Accessor, LiveH, WebPluginsService, SlotItem, SlotsService } from "@lemma/web";
import { PlusIcon, Popover, RefreshIcon, SearchField, SearchIcon, XIcon, iconView } from "@lemma/look";
import { plural } from "@lemma/web/format";
import styles from "./keys-page.css?inline";

const SECTION = SectionIds.keyboard;
/** The page's group for actions in no category. */
const GENERAL = "General";
/** How long a focus moved to a line waits for its first choice to be drawn before it takes the next one there. */
const SETTLE_MS = 100;

type Item = SlotItem<Action>;

/** A line's key, in the list and in `Deps.lines`: its action and its key, none for a line that gives it one. */
const lineOf = (id: string, key: string | undefined) => JSON.stringify([id, key ?? null]);
/** The page's + button, in `Deps.lines`. */
const ADD = "+";
/** Keys that, pressed alone, press what has focus: never a shortcut on their own. */
const NOT_SHORTCUTS = new Set(["enter", "space"]);

/** A line drawn, and how to focus it. */
interface Line {
  readonly focus: () => boolean;
  readonly element: Element;
}

interface Deps {
  readonly slots: SlotsService;
  readonly webPlugins: WebPluginsService;
  readonly overrides: () => KeyOverrides;
  readonly save: (next: KeyOverrides) => Promise<void>;
  /** Every action's keys now, for finding conflicts. */
  readonly bound: () => readonly { readonly id: string; readonly keys: readonly string[] }[];
  /**
   * How to focus each line drawn (its key, or the button that gives it one), by `lineOf`, and the page's + (`ADD`): a
   * key recorded, removed, or reset draws lines anew, and focus goes to what takes their place. Each focuses its
   * element and says whether it could (false once the element is gone), and `element` is where it is drawn.
   */
  readonly lines: Map<string, Line>;
  /** The focus waiting for the lines to draw (`focusLine`): its first choice, taken once it is drawn. */
  pending: { readonly first: string; readonly take: () => void; readonly cancel: () => void } | undefined;
  /** Runs `run` after `ms`, until the plugin stops. */
  readonly after: (ms: number, run: () => void) => () => void;
}

/** The same shortcuts, whatever order their actions came in. */
const sameOverrides = (a: KeyOverrides, b: KeyOverrides): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([id, keys]) => b[id]?.join("\n") === keys.join("\n"));

/** Sets an action's keys, dropping the override when they are its own again. */
const setKeys = (deps: Deps, action: Item, next: readonly string[] | undefined) =>
  void deps.save(withOverride(deps.overrides(), action.id, next, defaultKeys(action.keys)));

/**
 * Once the list has drawn again, focuses the first of the action's lines for `keys` that is there, else the page's +.
 * The list draws in a later task than the change, so this waits: it takes the first choice once the list around the
 * action's lines has changed and that line is drawn, and after `SETTLE_MS` whichever is there first.
 */
const focusLine = (deps: Deps, id: string, keys: readonly (string | undefined)[]) => {
  deps.pending?.cancel();
  const lines = [...keys.map((key) => lineOf(id, key)), ADD];
  let changed = false;
  const take = () => {
    if (changed && deps.lines.get(lines[0]!)?.focus() === true) finish();
  };
  const observer = new MutationObserver(() => {
    changed = true;
    take();
  });
  // The lists the action's lines are in now, and the page's: what a change to them redraws.
  const around = new Set<Element>();
  for (const [line, drawn] of deps.lines) {
    const list = line === ADD ? drawn.element : drawn.element.closest(".setting-row")?.parentElement;
    if (list != null && (line === ADD || (JSON.parse(line) as [string, string | null])[0] === id)) around.add(list);
  }
  for (const list of around) observer.observe(list, { childList: true, subtree: true });
  if (around.size === 0) changed = true;
  const finish = () => {
    observer.disconnect();
    stop();
    if (deps.pending === pending) deps.pending = undefined;
  };
  const stop = deps.after(SETTLE_MS, () => {
    finish();
    lines.some((line) => deps.lines.get(line)?.focus() === true);
  });
  const pending = { first: lines[0]!, take, cancel: finish };
  deps.pending = pending;
};

/** Keeps how to focus `line` while `element` is drawn, and takes a focus waiting for it. Returns what forgets it. */
const registerLine = (deps: Deps, line: string, element: HTMLElement) => {
  const focus = () => {
    if (!element.isConnected) return false;
    element.focus();
    return true;
  };
  const drawn = { focus, element };
  deps.lines.set(line, drawn);
  if (deps.pending?.first === line) deps.pending.take();
  return () => {
    if (deps.lines.get(line) === drawn) deps.lines.delete(line);
  };
};

interface RecorderProps {
  readonly onKeys: (binding: string) => void;
  readonly onCancel: (refocus: boolean) => void;
}

/**
 * Listens for one shortcut while focused: the first non-modifier press is it,
 * though not Enter or Space alone. Escape cancels (`refocus`, to put focus back
 * where recording started); focus leaving cancels too, as Tab does, which
 * moves it on.
 */
const Recorder = view<RecorderProps>("KeyRecorder", (h, props, model) => {
  const now = latest(model, "props", props);
  return h.span
    .class("key-recorder")
    .attrs({ tabindex: "0", role: "textbox", "aria-label": "Press a shortcut" })
    .on("blur", () => (props.onCancel(false), undefined))
    .onMount(
      ref<HTMLElement>((element) => {
        queueMicrotask(() => element.focus());
        // Its own listener, not the document's: stopping it here keeps every key pressed in it, Tab too, from the
        // keymap and the settings' Escape, which listen on the document.
        const keydown = (event: KeyboardEvent) => {
          event.stopPropagation();
          // Tab, with Shift or without, moves focus on as it does anywhere; leaving cancels.
          if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) return;
          event.preventDefault();
          if (event.key === "Escape") return now().onCancel(true);
          const binding = bindingOf(event);
          if (binding !== undefined && !NOT_SHORTCUTS.has(binding)) now().onKeys(binding);
        };
        element.addEventListener("keydown", keydown);
        return () => element.removeEventListener("keydown", keydown);
      }),
    )
    .children("Press keys…");
});

/** An action's name, with its category muted before it where nothing around it names that (`showCategory`). */
const actionName = (h: LiveH, action: Item, showCategory: boolean) => [
  showCategory && action.category ? h.span.class("shortcut-category").children(`${action.category}: `) : null,
  action.title,
];

interface BindingLineProps {
  readonly deps: Deps;
  readonly action: Item;
  readonly binding: string | undefined;
  readonly showCategory: boolean;
}

/**
 * One line of the list: an action and one of its keys, to change by pressing
 * new ones or to remove; without a key, a button to give it one. Reset puts
 * back the action's own keys once the user changed them. `showCategory` names
 * the action's category, where no heading above it does.
 */
const BindingLine = view<BindingLineProps>("BindingLine", (h, props, model) => {
  const { deps } = props;
  const now = latest(model, "props", props);
  const keys = () => keysFor(now().action.id, now().action.keys, deps.overrides());
  const defaults = defaultKeys(props.action.keys);
  const customized = deps.overrides()[props.action.id] !== undefined;
  const recording = local(model, "recording", false);
  // Built-in shortcuts may share a key on purpose (Escape closes whatever is open); a clash only counts when the user made it.
  const others = (() => {
    const key = props.binding;
    if (key === undefined) return [];
    const users = (conflicts(deps.bound()).get(key) ?? []).flatMap((id) => deps.slots.list(Actions).find((action) => action.id === id) ?? []);
    // The user set it on an action when it is not one of that action's own keys.
    const userSet = (action: Item) => !defaultKeys(action.keys).includes(key);
    return users.filter((other) => other.id !== props.action.id && (userSet(props.action) || userSet(other))).map(labelOf);
  })();
  const line = lineOf(props.action.id, props.binding);
  /** Its key's button, or the one that gives it one: what focus on this line goes to. */
  const target = ref<HTMLElement>((element) => registerLine(deps, line, element));
  const record = (binding: string) => {
    set(recording, false);
    const at = now().binding;
    setKeys(deps, now().action, at === undefined ? [...keys(), binding] : keys().map((key) => (key === at ? binding : key)));
    focusLine(deps, now().action.id, [binding]);
  };
  const key = props.binding;
  return h.div.class("setting-row shortcut-row", key === undefined && "unbound").children(
    h.div.class("setting-text").children(
      h.div
        .class("setting-title")
        .attr("data-tip", props.action.id)
        .children(
          ...actionName(h, props.action, props.showCategory),
          key !== undefined && !defaults.includes(key) ? h.span.class("shortcut-custom").children("custom") : null,
        ),
      others.length > 0 ? h.div.class("shortcut-conflict").children(`Also used by ${others.join(", ")}; the first one that applies runs.`) : null,
    ),
    h.div.class("setting-control shortcut-keys").children(
      get(recording)
        ? Recorder(h, {
            props: {
              onKeys: record,
              onCancel: (refocus) => {
                set(recording, false);
                if (refocus) focusLine(deps, now().action.id, [now().binding]);
              },
            },
          })
        : key === undefined
          ? h.button
              .class("shortcut-assign")
              .attr("aria-label", `Add a shortcut for ${labelOf(props.action)}`)
              .on("click", () => (set(recording, true), undefined))
              .onMount(target)
              .children(PlusIcon(h), "Add shortcut")
          : h.button
              .class("shortcut-key")
              .attrs({ "aria-label": `Change ${formatKeys(key)}`, "data-tip": "Change" })
              .on("click", () => (set(recording, true), undefined))
              .onMount(target)
              .children(h.kbd(formatKeys(key))),
      // Shown on hover beside the key, so the keys stay against the edge; after it, so Tab and the settings search reach the key first.
      h.span.class("shortcut-tools").children(
        customized
          ? h.button
              .class("icon-button")
              .attrs({
                "aria-label": `Reset ${labelOf(props.action)}`,
                "data-tip": defaults.length === 0 ? "Reset to none" : `Reset to ${defaults.map(formatKeys).join(", ")}`,
              })
              .on("click", () => {
                setKeys(deps, props.action, undefined);
                focusLine(deps, props.action.id, [props.binding, ...defaults, undefined]);
                return undefined;
              })
              .children(RefreshIcon(h))
          : null,
        !get(recording) && key !== undefined
          ? h.button
              .class("icon-button")
              .attrs({ "aria-label": `Remove ${formatKeys(key)} from ${labelOf(props.action)}`, "data-tip": "Remove" })
              .on("click", () => {
                const rest = keys().filter((other) => other !== key);
                setKeys(deps, props.action, rest);
                focusLine(deps, props.action.id, [...rest, undefined]);
                return undefined;
              })
              .children(XIcon(h))
          : null,
      ),
    ),
  );
});

/**
 * A line for each of an action's keys, or one to give it a key: what the settings search shows for an action. The line
 * without a key is in the list (`null`), so it is drawn by the same key each time.
 */
const actionLines = (deps: Deps, action: Item) =>
  view(`ActionLines:${action.id}`, (h) => {
    const keys = [...new Set(keysFor(action.id, action.keys, deps.overrides()))];
    return (keys.length === 0 ? [null] : keys).map((key) =>
      BindingLine(h, { key: lineOf(action.id, key ?? undefined), props: { deps, action, binding: key ?? undefined, showCategory: true } }),
    );
  });

interface NewBindingProps {
  readonly deps: Deps;
  readonly action: Item;
  readonly onDone: () => void;
}

/** The new binding's line at the top of the list: the action picked, waiting for its keys. */
const NewBinding = view<NewBindingProps>("NewBinding", (h, props) => {
  const keys = () => keysFor(props.action.id, props.action.keys, props.deps.overrides());
  return h.div.class("setting-row shortcut-row shortcut-new").children(
    h.div
      .class("setting-text")
      .children(
        h.div.class("setting-title").children(...actionName(h, props.action, true)),
        keys().length > 0 ? h.div.class("setting-desc").children(`Adds to ${keys().map(formatKeys).join(", ")}`) : null,
      ),
    h.div.class("setting-control shortcut-keys").children(
      Recorder(h, {
        props: {
          onKeys: (binding) => {
            props.onDone();
            setKeys(props.deps, props.action, [...keys(), binding]);
            focusLine(props.deps, props.action.id, [binding]);
          },
          onCancel: (refocus) => {
            props.onDone();
            if (refocus) focusLine(props.deps, props.action.id, []);
          },
        },
      }),
      // The pointer's way out (keys have Escape): Tab passes it by, on to the list, as leaving the recorder cancels.
      h.button
        .class("icon-button shortcut-cancel")
        .attrs({ "aria-label": "Cancel", "data-tip": "Cancel", tabindex: "-1" })
        .on("click", () => {
          props.onDone();
          focusLine(props.deps, props.action.id, []);
          return undefined;
        })
        .onMount(
          ref<HTMLElement>((element) => {
            // Pressing it keeps focus in the recorder, so the press is not taken for leaving it.
            const down = (event: Event) => event.preventDefault();
            element.addEventListener("pointerdown", down);
            return () => element.removeEventListener("pointerdown", down);
          }),
        )
        .children(XIcon(h)),
    ),
  );
});

interface AddBindingProps {
  readonly deps: Deps;
  readonly onPick: (action: Item) => void;
}

/** The + button: every action, searchable, to pick one to bind. */
const AddBinding = view<AddBindingProps>("AddBinding", (h, props, model) => {
  const query = local(model, "query", "");
  const choices = () =>
    props.deps.slots
      .list(Actions)
      .filter((action) => matchesQuery(get(query), `${labelOf(action)} ${action.keywords?.join(" ") ?? ""} ${action.id}`))
      .sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
  return Popover(h, {
    label: "Add shortcut",
    triggerClass: "icon-button shortcut-add",
    placement: "bottom-end",
    menuClass: "shortcut-menu",
    onOpen: () => set(query, ""),
    trigger: PlusIcon(h),
    children: (h, close) => {
      const shown = choices();
      return [
        h.label.class("shortcut-search").children(
          SearchIcon(h),
          h.input
            .attrs({ placeholder: "Search commands", "aria-label": "Search commands", autocomplete: "off", spellcheck: "false", "data-autofocus": "" })
            .prop(textValue, fieldText(get(query)))
            .on("input", ({ value }) => (set(query, value), undefined)),
        ),
        h.div
          .class("shortcut-choices")
          .attr("role", "listbox")
          .children(
            shown.length === 0
              ? h.div.class("picker-empty").children("No commands match")
              : shown.map((action) =>
                  h.button
                    .key(action.id)
                    .class("menu-item")
                    .attr("role", "option")
                    .on("click", () => {
                      close();
                      props.onPick(action);
                      return undefined;
                    })
                    .children(
                      h.span.class("menu-label").children(...actionName(h, action, true)),
                      h.span.class("menu-hint").children(keysFor(action.id, action.keys, props.deps.overrides()).map(formatKeys).join(" ")),
                    ),
                ),
          ),
      ];
    },
  });
});

interface KeysBodyProps {
  readonly deps: Deps;
  /** Each of the section's other groups' entries, asked in a memo of its own (`SettingsGroup.entries`). */
  readonly entriesOf: (group: SlotItem<SettingsGroup>) => readonly SettingsEntry[];
}

/**
 * Every binding, a group per category (those in none first, under General), by action name within it; the search finds
 * actions without keys too, to give them one.
 */
const KeysBody = view<KeysBodyProps>("KeysBody", (h, props, model) => {
  const { deps } = props;
  const query = local(model, "query", "");
  const adding = local<Item | undefined>(model, "adding", undefined);
  const keymapOn = deps.webPlugins.list().some((plugin) => plugin.id === KEYMAP_PLUGIN && plugin.state === "active");
  const actions = new Map(deps.slots.list(Actions).map((action) => [action.id, action]));
  const rows = bindingRows([...actions.values()], deps.overrides(), get(query), formatKeys);
  // A line per row by its action and key, and a group by its category's name, so one being re-recorded survives the
  // list updating.
  const lines = new Map<string, string[]>();
  for (const row of rows) {
    const category = row.action.category ?? GENERAL;
    lines.set(category, [...(lines.get(category) ?? []), lineOf(row.action.id, row.key)]);
  }
  const categories = [...lines.keys()].sort((a, b) => (a === GENERAL ? -1 : b === GENERAL ? 1 : a.localeCompare(b)));
  const bound = rows.filter((row) => row.key !== undefined).length;
  // What other plugins add to this section comes first: each group's entries asked in a memo of its own, as Settings
  // asks them (`SettingsGroup.entries`), so a keystroke asks no group again, and the rows that stay are drawn again only
  // for what they read.
  const extras = deps.slots
    .list(SettingsGroups)
    .filter((group) => group.section === SECTION && group.id !== SECTION)
    .map((group) => ({ group, shown: props.entriesOf(group).filter((entry) => matchesQuery(get(query), entry.text)) }));
  const picked = get(adding);
  return h.div
    .class("keys-page")
    .onMount(
      ref<HTMLElement>((page) => {
        // The + is the popover's own button, drawn by whatever provides it: found when it is wanted.
        const add = () => {
          const button = page.querySelector<HTMLElement>(".shortcut-add");
          if (button === null || !page.isConnected) return false;
          button.focus();
          return true;
        };
        const drawn = { focus: add, element: page };
        deps.lines.set(ADD, drawn);
        return () => {
          if (deps.lines.get(ADD) === drawn) deps.lines.delete(ADD);
        };
      }),
    )
    .children(
      SearchField(h, {
        value: get(query),
        onInput: (value) => set(query, value),
        placeholder: "Search by command or keys",
        label: "Search shortcuts",
        children: [
          h.span.class("shortcut-count").children(plural(bound, "shortcut")),
          AddBinding(h, { props: { deps, onPick: (action) => set(adding, action) } }),
        ],
      }),
      keymapOn ? null : h.p.class("callout").children("The keymap plugin is off, so shortcuts do nothing until it is back on (Settings › Plugins)."),
      extras.map(({ group, shown }) =>
        shown.length === 0
          ? null
          : h.section
              .key(`extra:${group.id}`)
              .class("settings-group")
              .children(
                group.title ? h.h3.class("settings-group-title").children(group.title) : null,
                h.div.class("settings-rows").children(shown.map((entry) => Contained(h, { slot: SettingsGroups, item: group, component: entry.view }))),
              ),
      ),
      picked === undefined
        ? null
        : h.div
            .key(`adding:${picked.id}`)
            .class("settings-rows")
            .children(NewBinding(h, { key: picked.id, props: { deps, action: picked, onDone: () => set(adding, undefined) } })),
      categories.length === 0
        ? h.p
            .key("empty")
            .class("settings-empty")
            .children(`No commands or keys match “${get(query).trim()}”`)
        : categories.map((category) =>
            h.section
              .key(`category:${category}`)
              .class("settings-group")
              .children(
                h.h3.class("settings-group-title").children(category),
                h.div.class("settings-rows").children(
                  (lines.get(category) ?? []).map((line) => {
                    const [id, key] = JSON.parse(line) as [string, string | null];
                    const action = actions.get(id);
                    return action === undefined ? null : BindingLine(h, { key: line, props: { deps, action, binding: key ?? undefined, showCategory: false } });
                  }),
                ),
              ),
          ),
    );
});

/**
 * Settings › Keyboard: every shortcut in one list, recorded by pressing it, a
 * + to bind any action, and how the composer sends. Shortcuts are the keymap
 * plugin's `bindings` config, so they live in config.jsonc; this page writes
 * them without depending on that plugin, so it stays put while the keymap
 * restarts with them.
 */
export default defineWebPlugin({
  id: "actions.keys-page",
  styles,
  requires: { slots: Slots, settings: Settings, webPlugins: WebPlugins, notify: Notify },
  setup: ({ slots, settings, webPlugins, notify }, plugin) => {
    // What was just saved, shown until the plugin list catches up with it, so a line just focused is not drawn away.
    const [pending, setPending] = signal<KeyOverrides>();
    const saved = () => overridesFrom(webPlugins.list());
    const overrides = () => pending() ?? saved();
    effect(() => {
      const waiting = pending();
      if (waiting !== undefined && sameOverrides(waiting, saved())) setPending(undefined);
    });
    const save = async (next: KeyOverrides) => {
      const keymap = webPlugins.list().find((candidate) => candidate.id === KEYMAP_PLUGIN);
      if (keymap === undefined) {
        notify.toast({ level: "error", message: "The keymap plugin is not installed" });
        return;
      }
      setPending(next);
      try {
        await webPlugins.setConfig(keymap, { bindings: Object.keys(next).length === 0 ? null : formatBindings(next) });
      } catch (error) {
        // Not saved: what shows is what is there.
        setPending(undefined);
        notify.report(error, "Could not save the shortcut");
      }
    };
    const bound = () => slots.list(Actions).map((action) => ({ id: action.id, keys: keysFor(action.id, action.keys, overrides()) }));
    const deps: Deps = {
      slots,
      webPlugins,
      overrides,
      save,
      bound,
      lines: new Map(),
      pending: undefined,
      after: (ms, run) => plugin.after(ms, run, { name: "focus a shortcut" }),
    };
    // Each other group's entries in a memo of its own, made the first time the page asks for the group, and held until
    // this plugin stops.
    const owner = currentOwner();
    const asked = new WeakMap<SlotItem<SettingsGroup>, Accessor<readonly SettingsEntry[]>>();
    const entriesOf = (group: SlotItem<SettingsGroup>) => {
      let found = asked.get(group);
      if (found === undefined) asked.set(group, (found = runWithOwner(owner, () => memo(() => group.entries()))));
      return found();
    };
    const resetAll = plugin.action("reset keys", () => save({}));

    slots.add(SettingsSections, {
      id: SECTION,
      order: 15,
      title: "Keyboard",
      icon: iconView("command"),
      description: "The keys for each command; a command's keys can be changed, or more added.",
      actions: view("KeysActions", (h) =>
        Object.keys(overrides()).length > 0
          ? h.button
              .class("button small")
              .on("click", () => (resetAll(), undefined))
              .children("Reset all")
          : null,
      ),
      body: view("KeysPage", (h) => KeysBody(h, { props: { deps, entriesOf } })),
    });
    // Browsing shows the body; these answer the settings search. An entry per action for as long as it is there, its
    // text read anew as its keys change, so a key changed in the search's results keeps its row, and focus in it.
    const made = new WeakMap<Item, SettingsEntry>();
    const entries = memo(() =>
      slots.list(Actions).map((action) => {
        let entry = made.get(action);
        if (entry === undefined) {
          entry = {
            get text() {
              return `shortcut keybinding hotkey ${labelOf(action)} ${keysFor(action.id, action.keys, overrides()).map(formatKeys).join(" ")}`;
            },
            view: actionLines(deps, action),
          };
          made.set(action, entry);
        }
        return entry;
      }),
    );
    slots.add(SettingsGroups, { id: SECTION, order: 10, section: SECTION, title: "Shortcuts", entries });
    slots.add(Actions, {
      id: "keys-page.open",
      order: 12,
      title: "Keyboard shortcuts",
      category: "Settings",
      keywords: ["hotkeys", "keybindings", "keys"],
      icon: iconView("command"),
      keys: "mod+/",
      run: () => settings.open(SECTION),
    });
  },
});
