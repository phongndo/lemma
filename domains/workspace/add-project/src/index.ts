import { WorkspaceChannels } from "@lemma/workspace";
import { tildePath } from "@lemma/web/format";
import { Actions } from "@lemma/actions";
import { Dialogs, Layers } from "@lemma/frame";
import { Client, Notify, Slots, currentOwner, defineWebPlugin, get, Highlighted, memo, onCleanup, owned, ref, set, stateOf, view } from "@lemma/web";
import { Workspace, WorkspaceActionIds } from "@lemma/workspace/web";
import type { DialogsService } from "@lemma/frame";
import type { Accessor, ClientService, LiveH, NotifyService, WebPluginContext } from "@lemma/web";
import type { WorkspaceService } from "@lemma/workspace/web";
import { ChevronIcon, FolderIcon, FolderPlusIcon, GitBranchIcon, SearchList, Spinner, iconView } from "@lemma/look";
import type { SearchListRow } from "@lemma/look";
import { above, listRows } from "./rows.ts";
import type { Listing, Row } from "./rows.ts";
import styles from "./add-project.css?inline";

const DIALOG = "add-project";

interface Deps {
  readonly client: ClientService;
  readonly workspace: WorkspaceService;
  readonly notify: NotifyService;
  readonly dialogs: DialogsService;
  readonly plugin: Pick<WebPluginContext<unknown>, "after">;
}

const withSlash = (path: string) => (path.endsWith("/") ? path : `${path}/`);

let opened = 0;

/** A value of the current owner's (the dialog's instance), read and set as a signal is, and let go when it ends. */
const own = <T>(initial: T): [Accessor<T>, (next: T | ((was: T) => T)) => void] => {
  const made = stateOf(currentOwner()!, initial);
  return [() => get(made), (next) => set(made, next)];
};

/** One dialog's picking: what is typed, the folders it lists, and what is under way, until it closes. */
interface Picking {
  readonly headingId: string;
  readonly value: Accessor<string>;
  readonly listing: Accessor<Listing | undefined>;
  readonly rows: Accessor<readonly Row[]>;
  readonly active: Accessor<number>;
  readonly loading: Accessor<boolean>;
  readonly busy: Accessor<boolean>;
  readonly home: Accessor<string | undefined>;
  readonly update: (next: string) => void;
  readonly go: (path: string) => void;
  readonly pick: (row: Row | undefined) => void;
  readonly moveTo: (index: number) => void;
  readonly settled: (act: () => void) => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly close: () => void;
  /** The field, once it is placed: it takes the focus, its caret at the end. */
  readonly field: (element: HTMLInputElement) => void;
  readonly list: (element: HTMLElement) => void;
}

/**
 * Starts picking, for as long as the current owner lasts (the dialog's instance): what its Solid component kept in its
 * body. The first path, `~/`, is listed at once, and the host user's home is asked for, for `~`.
 */
const startPicking = (deps: Deps): Picking => {
  // Unique per instance: the page could show two lists.
  const headingId = `add-project-heading-${++opened}`;
  const { client, workspace, notify, dialogs, plugin } = deps;
  const [value, setValue] = own("");
  const [listing, setListing] = own<Listing | undefined>(undefined);
  const [active, setActive] = own(0);
  const [loading, setLoading] = own(false);
  const [busy, setBusy] = own(false);
  const [home, setHome] = own<string | undefined>(undefined);
  /** The dialog closed: what it started and ends later closes nothing, since another may show by then. */
  let ended = false;
  let input: HTMLInputElement | undefined;
  let list: HTMLElement | undefined;
  let request = 0;
  let debounce: (() => void) | undefined;
  /** The path last asked for, and the one the folders shown answer (listed, or failed to be). */
  let asked: string | undefined;
  let answered: string | undefined;
  /** A key that picks, waiting for `answered` to catch up with what is typed. */
  let waiting: (() => void) | undefined;
  /** A row was moved to (↑/↓, the pointer) since the path last changed: the folders arriving leave it chosen. */
  let chosen = false;

  const rows = memo(() => listRows(value(), listing(), home()));

  const close = () => {
    if (!ended && dialogs.current() === DIALOG) dialogs.open(undefined);
  };
  /** List `typed`, highlighting the folder named `select` when it is there. */
  const refresh = async (typed: string, select?: string) => {
    const id = ++request;
    asked = typed;
    setLoading(true);
    try {
      const next = await client.channel.call(WorkspaceChannels.browse, { partialPath: typed });
      if (id !== request) return;
      setListing(next);
      const index = rows().findIndex((row) => row.kind === "entry" && row.entry.name === select);
      if (index !== -1 || !chosen) setActive(Math.max(index, 0));
      else setActive((at) => Math.min(at, rows().length - 1));
      // Once the rows arriving are drawn.
      plugin.after(0, () => {
        if (list !== undefined) list.scrollTop = 0;
        if (index > 0) list?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
      });
    } catch {
      if (id === request) setListing(undefined);
    } finally {
      if (id === request) {
        setLoading(false);
        answered = typed;
        const run = waiting;
        waiting = undefined;
        run?.();
      }
    }
  };
  const update = (next: string, immediate = false, select?: string) => {
    setValue(next);
    waiting = undefined;
    chosen = false;
    debounce?.();
    debounce = undefined;
    if (immediate) void refresh(next, select);
    else debounce = plugin.after(50, () => void refresh(next), { name: "list the folders typed" });
  };
  /** Puts the caret at the end of `text`, written into the field now, before the field is drawn with it. */
  const caretTo = (text: string) => {
    if (input === undefined) return;
    input.value = text;
    input.focus();
    input.setSelectionRange(text.length, text.length);
  };
  const go = (path: string, select?: string) => {
    const next = withSlash(tildePath(path, home()));
    update(next, true, select);
    caretTo(next);
  };
  const up = () => {
    // `~/` goes up too, to the folder holding the home folder.
    const to = above(value(), home());
    if (to !== undefined) go(to.path, to.from);
  };

  const open = async (path: string) => {
    setBusy(true);
    try {
      if (await workspace.open(path)) close();
    } catch (error) {
      notify.report(error, "Could not open the folder");
    } finally {
      setBusy(false);
    }
  };
  const create = async (path: string) => {
    setBusy(true);
    try {
      const status = await client.channel.call(WorkspaceChannels.createDirectory, { path });
      if (await workspace.open(status.path)) close();
    } catch (error) {
      notify.report(error, "Could not create the folder");
    } finally {
      setBusy(false);
    }
  };
  const pick = (row: Row | undefined) => {
    if (busy()) return;
    if (row === undefined) {
      if (value().trim() !== "") void open(value());
      return;
    }
    switch (row.kind) {
      case "here":
        void open(row.path);
        return;
      case "up":
        go(row.path, row.from);
        return;
      case "entry":
        void open(row.entry.path);
        return;
      case "create":
        void create(row.path);
        return;
    }
  };
  const moveTo = (index: number) => {
    chosen = true;
    setActive(index);
  };

  /** Runs a key that picks on the rows of what is typed: now, or once its folders arrive, asked for at once. */
  const settled = (act: () => void) => {
    if (answered === value()) return act();
    waiting = act;
    if (asked !== value()) {
      debounce?.();
      debounce = undefined;
      void refresh(value());
    }
  };

  const caretAtEnd = () => input !== undefined && input.selectionStart === value().length && input.selectionEnd === value().length;
  /** Its own keys, before the list's: into the folder highlighted, and up. */
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.key === "Tab" && !event.shiftKey) || (event.key === "ArrowRight" && caretAtEnd())) {
      event.preventDefault();
      settled(() => {
        const row = rows()[active()];
        if (row?.kind === "entry") go(row.entry.path);
      });
    } else if (event.key === "Backspace" && value().endsWith("/") && caretAtEnd() && value().length > 1) {
      event.preventDefault();
      up();
    }
  };

  const initial = "~/";
  update(initial, true);
  // The host user's home, for `~`: `..` from it, or a typed `/`, goes on to the disk's root.
  void client.channel.call(WorkspaceChannels.browse, { partialPath: "~/" }).then(
    (found) => setHome(found.parent),
    () => {
      /* absolute paths still work */
    },
  );
  onCleanup(() => {
    ended = true;
    debounce?.();
    // Closed, nothing waiting may open a project.
    waiting = undefined;
    request++;
  });

  return {
    headingId,
    value,
    listing,
    rows,
    active,
    loading,
    busy,
    home,
    update: (next) => update(next),
    go: (path) => go(path),
    pick,
    moveTo,
    settled,
    onKeyDown,
    close,
    field: (element) => {
      input = element;
      caretTo(value());
    },
    list: (element) => (list = element),
  };
};

/** What a row shows. */
const content = (h: LiveH, picking: Picking, row: Row) => {
  const home = picking.home();
  switch (row.kind) {
    case "here":
      return [
        FolderIcon(h),
        h.span.class("palette-name").children("Open ", h.span.class("palette-mono").children(tildePath(row.path, home).replace(/(.)\/+$/, "$1"))),
      ];
    case "up":
      return [
        FolderIcon(h),
        h.span
          .class("palette-name", "palette-mono")
          .children(h.span.attr("aria-hidden", "true").children(".."), h.span.class("tw:sr-only").children(`Up to ${tildePath(row.path, home)}`)),
      ];
    case "create":
      return [FolderPlusIcon(h), h.span.class("palette-name").children("Create folder ", h.span.class("palette-mono").children(tildePath(row.path, home)))];
    case "entry":
      return [
        row.entry.git ? GitBranchIcon(h) : FolderIcon(h),
        h.span.class("palette-name").children(Highlighted(h, { text: row.entry.name, matches: row.entry.matches })),
        h.button
          .class("icon-button", "palette-into")
          .attrs({ type: "button", "aria-label": `Show folders in ${row.entry.name}`, "data-tip": "Show folders inside", tabindex: "-1" })
          // The innermost handler takes the click, so the row's own pick does not run.
          .on("click", () => (picking.go(row.entry.path), undefined))
          .onMount(
            ref<HTMLElement>((button) => {
              // Nor does a row's listener of its own, past the button.
              const stop = (event: Event) => event.stopPropagation();
              button.addEventListener("click", stop);
              return () => button.removeEventListener("click", stop);
            }),
          )
          .children(ChevronIcon(h)),
      ];
  }
};

/**
 * Pick a folder on the host by typing its path, in a search list (`SearchList`). Matching folders list as you
 * type (letters in order match). As in every search list, ↑ and ↓ move, and
 * Enter, a click, or mod+1 … mod+9 picks a row: a folder opens, a name that
 * matches nothing is created. Tab, → at the end, or a row's chevron goes into
 * the highlighted folder; at a slash the first row opens the folder typed, and
 * `..` or Backspace goes up with the folder left highlighted. A key that picks
 * waits for the folders of what is typed, so it never acts on the last path's.
 */
const AddProjectDialog = view<{ deps: Deps }>("AddProjectDialog", (h, props, model) => {
  const picking = owned(model, "picking", () => startPicking(props.deps));
  const { rows, active, listing, value } = picking;
  const listed: SearchListRow[] = [
    ...rows().map((row, index): SearchListRow => ({
      type: "option",
      index,
      content: (h) => content(h, picking, row),
      ...(row.kind === "create" ? { class: "create" } : {}),
    })),
    ...(listing()?.truncated === true ? [{ type: "note" as const, label: `Showing the first ${listing()!.entries.length}` }] : []),
  ];
  const loading = picking.loading();
  return SearchList(h, {
    labelledBy: picking.headingId,
    heading: h.h2.id(picking.headingId).class("add-project-heading").children("Add project"),
    lead: FolderIcon(h),
    trail: loading || picking.busy() ? Spinner(h) : null,
    value: value(),
    onInput: picking.update,
    fieldLabel: "Folder path",
    placeholder: "Type a folder path on the host",
    field: picking.field,
    rows: listed,
    empty: !loading && listing() === undefined && value() !== "" ? "No folder here. Check the path." : undefined,
    list: picking.list,
    active: active(),
    onActive: picking.moveTo,
    onPick: (index, quick) => {
      // A quick key waits for the folders of what is typed; a click is on a row shown.
      if (!quick) picking.pick(rows()[index]);
      else
        picking.settled(() => {
          const row = rows()[index];
          if (row !== undefined) picking.pick(row);
        });
    },
    onSubmit: () => picking.settled(() => picking.pick(rows()[active()])),
    onEscape: picking.close,
    onClose: picking.close,
    onKeyDown: picking.onKeyDown,
    footer: [
      h.span(h.kbd("↑"), h.kbd("↓"), " move"),
      h.span(h.kbd("↵"), ` ${rows()[active()]?.kind === "create" ? "create" : "open"}`),
      h.span(h.kbd("⇥"), " go into"),
      h.span(h.kbd("⌫"), " up"),
      h.span.class("palette-foot-end").children(h.kbd("esc"), " close"),
    ],
  });
});

/** Pick a folder on the host to start chats in. */
export default defineWebPlugin({
  id: "workspace.add-project",
  styles,
  requires: { client: Client, workspace: Workspace, notify: Notify, dialogs: Dialogs, slots: Slots },
  setup: (services, plugin) => {
    const { dialogs, slots } = services;
    const deps: Deps = { ...services, plugin };
    slots.add(Layers, {
      id: DIALOG,
      order: 10,
      component: view("AddProjectLayer", (h) => (dialogs.current() === DIALOG ? AddProjectDialog(h, { props: { deps } }) : null)),
    });
    slots.add(Actions, {
      id: WorkspaceActionIds.addProject,
      order: 6,
      title: "Add project…",
      category: "Projects",
      keywords: ["open folder", "directory"],
      icon: iconView("folder-plus"),
      run: () => dialogs.open(DIALOG),
    });
  },
});
