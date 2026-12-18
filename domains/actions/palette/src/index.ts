import type { InteractionRequest } from "@lemma/contracts";
import type { CommandInfo } from "@lemma/commands";
import { keysFor, overridesFrom, shownKeys, ActionIds, Actions, PaletteSources } from "@lemma/actions";
import { formatKeys, matchesKeys } from "@lemma/web/keys";
import { loadStrings, save } from "@lemma/web/storage";
import { relativeTime, tildePath } from "@lemma/web/format";
import { remember } from "@lemma/web/match";
import { isBlank, sessionTitle, Threads, ThreadWaits, waitingOn } from "@lemma/threads";
import { SessionChannels } from "@lemma/sessions";
import type { SessionInfo } from "@lemma/sessions";
import { Commands } from "@lemma/commands/web";
import { dialogOpen, Dialogs, failItem, itemsWhere, Layers, runItem } from "@lemma/frame";
import {
  Client,
  Interactions,
  Slots,
  WebPlugins,
  currentOwner,
  defineWebPlugin,
  effect,
  Highlighted,
  Isolated,
  memo,
  on,
  onCleanup,
  ref,
  ownSignal,
  signalOf,
  untrack,
  view,
} from "@lemma/web";
import { folderName, Workspace } from "@lemma/workspace/web";
import type { PaletteItem, PalettePage, PaletteSource } from "@lemma/actions";
import type { DialogsService, DialogState } from "@lemma/frame";
import type { Content, InteractionsService, LiveH, QuestionState, SlotComponent, SlotItem, SlotsService, WebPluginContext } from "@lemma/web";
import { ArrowLeftIcon, CheckIcon, ChevronIcon, iconView, SearchList, Spinner } from "@lemma/look";
import type { SearchListRow } from "@lemma/look";
import { errorMessage } from "@lemma/contracts";
import { listRows, optionRows, searchAnswered } from "./rows.ts";
import type { Found, Item, Row } from "./rows.ts";
import styles from "./palette.css?inline";

const DIALOG = "palette";
/** What opens it, and closes it while it shows. */
const CLOSE_KEYS = "mod+k";

interface Deps {
  readonly interactions: InteractionsService;
  readonly dialogs: DialogsService;
  readonly slots: SlotsService;
  /** The keys that open it, and close it while it shows: its own, or what the user bound it to. Reactive. */
  readonly closeKeys: () => readonly string[];
  /** Runs a search once typing has paused: the plugin's timer, which ends with it. */
  readonly after: WebPluginContext<void>["after"];
}

/** What the palette asks: a host question, or one of its own (renaming a session). */
type Question =
  | { readonly type: "select"; readonly title: string; readonly detail?: string | undefined; readonly options: readonly Item[] }
  | { readonly type: "ask"; readonly title: string; readonly placeholder?: string | undefined; readonly secret?: boolean | undefined }
  | { readonly type: "confirm"; readonly title: string; readonly detail?: string | undefined };

interface Asking {
  readonly id: string;
  readonly question: Question;
  /** Where its reply stands (a host question's `QuestionState`): one on its way waits, and one refused says why. */
  readonly state: QuestionState;
  readonly answer: (value: string) => void;
  readonly dismiss: () => void;
  /** What Escape does to it, as the footer says: cancels a command's question, goes back from an item's, or closes the palette that opened at it. */
  readonly escape: "cancel" | "back" | "close";
}

/** A page opened above the top level, and how the list it was opened from was left: what was typed, the row chosen. */
interface Opened {
  readonly page: PalettePage;
  readonly from: { readonly query: string; readonly active: number; readonly key: string | undefined };
}

const RECENT_KEY = "lemma.palette.recent";
/** A source's `search` is asked once this many letters are typed, and typing has paused this long (ms). */
const SEARCH_MIN = 2;
const SEARCH_PAUSE = 200;

const loadRecent = (): string[] => loadStrings(RECENT_KEY);

const hostIcon = (command: CommandInfo): SlotComponent => {
  switch (command.category) {
    case "Git":
      return iconView("git-branch");
    case "Host":
      return iconView(command.id === "host.reload" ? "refresh" : "puzzle");
    case "Providers":
      return iconView("key");
    default:
      return iconView("command");
  }
};

/** A question the palette shows: any but a form, which the question dialog draws. */
type PaletteQuestion = Exclude<InteractionRequest, { readonly type: "form" }>;
const inPalette = (request: InteractionRequest): request is PaletteQuestion => request.type !== "form";

const fromInteraction = (request: PaletteQuestion): Question => {
  switch (request.type) {
    case "select":
      return {
        type: "select",
        title: request.title,
        detail: request.detail,
        options: request.options.map((option) => ({
          key: option.value,
          title: option.label,
          detail: option.description,
          keywords: [option.value, ...(option.description === undefined ? [] : [option.description])],
        })),
      };
    case "ask":
      return { type: "ask", title: request.title, placeholder: request.placeholder, secret: request.secret };
    case "confirm":
      return { type: "confirm", title: request.title, detail: request.detail };
  }
};

const CONFIRM: readonly Item[] = [
  { key: "yes", title: "Yes" },
  { key: "no", title: "No" },
];

type ItemRow = Extract<Row, { type: "item" }>;

/** One opening of the palette: its subject is the action whose keys opened it, to ask for its value or show its page. */
type Opening = Extract<DialogState, { readonly _tag: "Open" }>;

/** An item run with the palette open (a host command, which may ask questions), by its run's `seq`, until it settles. */
type Run = { readonly _tag: "Idle" } | { readonly _tag: "Running"; readonly seq: number; readonly item: Item };

const notRunning: Run = { _tag: "Idle" };

/**
 * Another plugin's source as the palette reads it: one whose `items` throws lists nothing and leaves as its plugin's
 * fault (`failItem`), so the palette lists the rest. A `search` that throws fails as one whose promise rejects.
 */
const guarded = (slots: SlotsService, source: SlotItem<PaletteSource>): SlotItem<PaletteSource> => {
  const search = source.search;
  return {
    ...source,
    items: () => {
      try {
        return source.items();
      } catch (error) {
        failItem(slots, PaletteSources, source, error);
        return [];
      }
    },
    ...(search === undefined
      ? {}
      : {
          search: (text, options) => {
            try {
              return search(text, options);
            } catch (error) {
              return Promise.reject(error);
            }
          },
        }),
  };
};

/** Whether run `seq` is the one `run` holds, so its end applies: a run started since keeps the palette as it is. */
const runEnded = (run: Run, seq: number) => run._tag === "Running" && run.seq === seq;

/**
 * Cmd+K (Ctrl+K on Windows and Linux): search everything the app can do or
 * open. Every plugin's actions, the host's commands, threads, and projects
 * share one ranked list; an item with a `page` opens a list of its own in its
 * place. While open, the palette shows the host's questions in place of the
 * question dialog, so a command that asks (which branch? what name?)
 * continues here.
 *
 * Its state is made each time it opens, under the owner its closing ends, and what it returns draws it: its states end
 * with that owner, and what they hold (its field, its questions) with them. Each opening (`seq`) draws the list afresh
 * (its own key), so it takes the focus again and gives it back when it closes.
 */
function openPalette(deps: Deps, opening: Opening): (h: LiveH) => Content {
  const { interactions, dialogs, slots } = deps;
  const owner = currentOwner()!;
  const key = `palette-${opening.seq}`;
  const [query, setQuery] = signalOf(owner, "");
  const [filter, setFilter] = signalOf(owner, "");
  const [active, setActive] = signalOf(owner, 0);
  const [pages, setPages] = signalOf<readonly Opened[]>(owner, []);
  /** The page showing, if not the top level. */
  const page = () => pages().at(-1)?.page;
  /** How many pages it opened at: one when an action's keys opened it at its page, which is then where it starts. */
  const [start, setStart] = signalOf(owner, 0);
  /** There is a list to go back to: a page opened from another, not the one it opened at. */
  const canGoBack = () => pages().length > start();
  const [run, setRun] = signalOf<Run>(owner, notRunning);
  /** The item running with the palette open, while it runs. */
  const running = () => {
    const now = run();
    return now._tag === "Running" ? now.item : undefined;
  };
  /** Numbers the runs: only a run's own end moves `run` on. */
  let runs = 0;
  const [local, setLocal] = signalOf<Asking | undefined>(owner, undefined);
  const [recent, setRecent] = signalOf(owner, loadRecent());
  let input: HTMLInputElement | undefined;
  let disposed = false;
  // The host's questions show here while the palette is open, but a form, which needs its dialog.
  onCleanup(interactions.claim(inPalette));

  /** Closes this opening: one opened since stays. */
  const close = () => dialogs.close(opening.seq);
  const choose = (item: Item) => {
    const next = remember(recent(), item.key);
    setRecent(next);
    save(RECENT_KEY, JSON.stringify(next));
    if (item.page !== undefined) return openPage(item.page());
    if (item.input !== undefined) return void setLocal(askFor(item, item.input()));
    if (item.keepOpen === true) return void execute(item);
    // Closing puts focus back first, so an item that opens a dialog or focuses the prompt keeps its focus.
    close();
    queueMicrotask(() => void item.run?.());
  };
  /** Runs with the palette open, showing the questions it asks, until it settles. */
  const execute = async (item: Item) => {
    const seq = ++runs;
    setRun({ _tag: "Running", seq, item });
    setQuery("");
    setActive(0);
    const outcome = await Promise.resolve(item.run?.()).catch(() => false);
    // This palette may have closed while it ran; a palette opened since is not its to close.
    if (disposed || !runEnded(untrack(run), seq)) return;
    setRun(notRunning);
    if (outcome !== false) close();
  };

  /**
   * An item that asks for a value first asks here; answering runs it. Dismissed, it goes back to the list, or closes the
   * palette when the item's keys opened it asking (`opening`), as there is no list the person saw to go back to.
   */
  const askFor = (item: Item, question: { readonly title: string; readonly placeholder?: string }, opening = false): Asking => ({
    id: `input:${item.key}`,
    question: { type: "ask", title: question.title, placeholder: question.placeholder },
    state: { _tag: "Open" },
    answer: (value) => {
      setLocal(undefined);
      close();
      void item.run?.(value);
    },
    dismiss: () => (opening ? close() : setLocal(undefined)),
    escape: opening ? "close" : "back",
  });

  /** Each source as read through `guarded`, made once for this opening. */
  const read = new WeakMap<SlotItem<PaletteSource>, SlotItem<PaletteSource>>();
  const sources = () =>
    slots.list(PaletteSources).map((source) => {
      let made = read.get(source);
      if (made === undefined) read.set(source, (made = guarded(slots, source)));
      return made;
    });

  /**
   * Shows `next` in place of the list, at its current item if it marks one (the theme showing); the list is kept as it
   * was left, to go back to.
   */
  const openPage = (next: PalettePage) => {
    setPages((stack) => [...stack, { page: next, from: { query: query(), active: active(), key: items()[active()]?.item.key } }]);
    setQuery("");
    setActive(
      Math.max(
        0,
        items().findIndex((row) => row.item.current === true),
      ),
    );
  };
  /** Goes back to the list the page showing was opened from, as it was left: at the row chosen, though rows moved. */
  const back = () => {
    const top = pages().at(-1);
    if (top === undefined) return;
    setPages((stack) => stack.slice(0, -1));
    setQuery(top.from.query);
    const at = items().findIndex((row) => row.item.key === top.from.key);
    setActive(at === -1 ? Math.min(top.from.active, Math.max(items().length - 1, 0)) : at);
  };
  /** What is typed: a question's answer or filter, else the search; either starts again at the first row. */
  const type = (next: string) => {
    if (asking() !== undefined) setFilter(next);
    else setQuery(next);
    setActive(0);
  };

  // Host questions take precedence: a running command is waiting on them.
  const asking = memo((): Asking | undefined => {
    const request = interactions.open().find(inPalette);
    if (request === undefined) return local();
    return {
      id: request.id,
      question: fromInteraction(request),
      state: interactions.state(request.id),
      answer: (value) =>
        interactions.answer(
          request.id,
          request.type === "confirm"
            ? { type: "confirm", value: value === "yes" }
            : request.type === "ask"
              ? { type: "ask", value }
              : { type: "select", value },
        ),
      dismiss: () => interactions.dismiss(request.id),
      escape: "cancel",
    };
  });

  // A new question starts with an empty field and the first option.
  effect(
    on(
      () => asking()?.id,
      () => {
        setFilter("");
        setActive(0);
        queueMicrotask(() => input?.focus());
      },
    ),
  );

  const [found, setFound] = signalOf<Found | undefined>(owner, undefined);
  /** Numbers the searches: only the latest one's answer shows. */
  let searches = 0;
  effect(() => {
    const typed = query().trim();
    const shown = page();
    // At the top level every source's search; on a page, its own.
    const lists =
      shown === undefined
        ? sources().map((source) => ({ search: source.search, label: source.searchLabel ?? source.label }))
        : [{ search: shown.search, label: shown.searchLabel ?? shown.title.toLowerCase() }];
    const searching = lists.flatMap(({ search, label }) => (search === undefined ? [] : [{ label, search }]));
    if (asking() !== undefined || running() !== undefined || typed.length < SEARCH_MIN || searching.length === 0) return void setFound(undefined);
    const labels = searching.map((source) => source.label);
    const seq = ++searches;
    setFound({ _tag: "Searching", seq, text: typed, labels });
    const abort = new AbortController();
    const cancel = deps.after(SEARCH_PAUSE, () => {
      const answers = searching.map((source) =>
        source.search(typed, { signal: abort.signal }).then(
          (items) => ({ label: source.label, items }),
          (error: unknown) => ({ label: source.label, items: [], error: errorMessage(error) }),
        ),
      );
      void Promise.all(answers).then((groups) => {
        if (!abort.signal.aborted) setFound((now) => searchAnswered(now, seq, groups));
      });
    });
    onCleanup(() => {
      cancel();
      abort.abort();
    });
  });

  const rows = memo((): Row[] => {
    const current = asking();
    if (current !== undefined) {
      const question = current.question;
      if (question.type === "ask") return [];
      return optionRows(question.type === "confirm" ? CONFIRM : question.options, filter());
    }
    if (running() !== undefined) return [];
    return listRows({ query: query(), sources: sources(), page: page(), recent: recent(), found: found() });
  });

  const items = memo(() => rows().filter((row): row is ItemRow => row.type === "item"));

  /** A reply to the question asked is on its way: the field and the options wait for the host to take it. */
  const replying = () => {
    const tag = asking()?.state._tag;
    return tag === "Answering" || tag === "Dismissing";
  };

  const submit = () => {
    const current = asking();
    if (current !== undefined) {
      if (replying()) return;
      if (current.question.type === "ask") {
        if (filter().trim() !== "") current.answer(filter());
        return;
      }
      const picked = items()[active()];
      if (picked !== undefined) current.answer(picked.item.key);
      return;
    }
    const picked = items()[active()]?.item;
    if (picked === undefined) return;
    choose(picked);
  };

  /** Its own keys, before the list's (`SearchList`): those that close it, and Backspace back out of a question or page. */
  const onKeyDown = (event: KeyboardEvent) => {
    // Its own keys close it, as its footer says, before a list takes them (Ctrl+K moves up one where mod is Ctrl).
    if (deps.closeKeys().some((keys) => matchesKeys(keys, event))) {
      event.preventDefault();
      close();
    } else if (event.key === "Backspace" && local()?.escape === "back" && filter() === "") {
      event.preventDefault();
      setLocal(undefined);
    } else if (event.key === "Backspace" && asking() === undefined && running() === undefined && canGoBack() && query() === "") {
      event.preventDefault();
      back();
    }
  };
  const escape = () => {
    const current = asking();
    // Dismissing a command's question cancels the command; the palette stays for the next thing.
    if (current !== undefined) current.dismiss();
    else if (running() === undefined && query() !== "") type("");
    else if (running() === undefined && canGoBack()) back();
    else close();
  };

  // Opened by an action's keys at its page or its question, it starts there: Escape closes it, not going back to a list never seen.
  const requested = typeof opening.subject === "string" ? opening.subject : undefined;
  const at =
    requested === undefined
      ? undefined
      : sources()
          .flatMap((source) => source.items())
          .find((candidate) => candidate.key === `action:${requested}`);
  if (at?.page !== undefined) {
    openPage(at.page());
    setStart(1);
  } else if (at?.input !== undefined) setLocal(askFor(at, at.input(), true));
  onCleanup(() => {
    disposed = true;
    input = undefined;
  });

  const value = () => (asking() === undefined ? query() : filter());
  const placeholder = () => {
    const question = asking()?.question;
    if (question?.type === "ask") return question.placeholder ?? "Type an answer";
    if (question !== undefined) return "Filter";
    if (running() !== undefined) return `Running ${running()!.title.replace(/…$/, "")}…`;
    // A page names itself in the empty field: `Dark theme`.
    if (page() !== undefined) return page()!.placeholder ?? page()!.title;
    return "Search commands, threads, and projects";
  };
  const heading = () => {
    const question = asking()?.question;
    const command = running()?.title.replace(/…$/, "");
    if (question === undefined) return command;
    return command === undefined ? question.title : `${command} › ${question.title}`;
  };
  const secret = () => {
    const question = asking()?.question;
    return question?.type === "ask" && question.secret === true;
  };
  /** What a question is about (the command a tool asks to run, say), shown under the field. */
  const questionDetail = () => {
    const question = asking()?.question;
    return question?.type === "confirm" || question?.type === "select" ? question.detail : undefined;
  };
  /** Why the host refused the reply to the question asked, to answer again. */
  const refusal = () => {
    const state = asking()?.state;
    return state?._tag === "Failed" ? state.error : undefined;
  };
  /** Rows in a list where some have an icon keep its room without one, so their names line up. */
  const iconRoom = memo(() => items().some((row) => row.item.icon !== undefined));
  /** And the room of the chevron of a row that opens a page, so their shortcuts end in line. */
  const moreRoom = memo(() => items().some((row) => row.item.page !== undefined));
  /** A question the palette did not claim (a form) shows over it: it steps out of sight, keeping its field to go back to. */
  const behind = () => interactions.open().some((request) => !interactions.claimed(request));

  /** What an option shows: its icon, name, detail, keys, and whether it is current or opens a page. */
  const content = (h: LiveH, row: ItemRow): Content => [
    row.item.icon !== undefined ? Isolated(h, { component: row.item.icon }) : iconRoom() ? h.span.class("palette-icon-room").attr("aria-hidden", "true") : null,
    h.span
      .class("palette-name")
      .children(
        row.item.category ? h.span.class("palette-category").children(row.item.category, ": ") : null,
        Highlighted(h, { text: row.item.title, matches: row.matches }),
      ),
    h.span.class("palette-hint", "tw:truncate").children(row.item.detail ?? null),
    row.item.shortcut ? h.kbd.class("palette-kbd").children(row.item.shortcut) : null,
    row.item.current === true ? h.span.class("palette-current").attr("aria-label", "current").children(CheckIcon(h)) : null,
    row.item.page !== undefined
      ? h.span.class("palette-more").attr("aria-hidden", "true").children(ChevronIcon(h))
      : moreRoom()
        ? h.span.class("palette-more").attr("aria-hidden", "true")
        : null,
  ];
  const listed = memo(() =>
    rows().map((row): SearchListRow => (row.type === "item" ? { type: "option", index: row.index, content: (h) => content(h, row) } : row)),
  );

  /** Before the field: a spinner while a command runs, the way back from a page, else a chevron. */
  const lead = (h: LiveH): Content => {
    if ((running() !== undefined && asking() === undefined) || replying()) return Spinner(h);
    if (!canGoBack() || asking() !== undefined) return ChevronIcon(h);
    return h.button
      .class("icon-button", "palette-back")
      .attrs({ type: "button", "aria-label": "Back", "data-tip": "Back" })
      .on("click", () => (back(), undefined))
      .onMount(
        // A press keeps the focus in the field.
        ref<HTMLElement>((button) => {
          const keep = (event: MouseEvent) => event.preventDefault();
          button.addEventListener("mousedown", keep);
          return () => button.removeEventListener("mousedown", keep);
        }),
      )
      .children(ArrowLeftIcon(h));
  };

  /** What the keys do now, under the list. */
  const footer = (h: LiveH): Content => {
    const current = asking();
    if (current !== undefined)
      return [h.span(h.kbd("↵"), ` ${current.question.type === "ask" ? "submit" : "choose"}`), h.span(h.kbd("esc"), ` ${current.escape}`)];
    const keys = deps.closeKeys()[0];
    return [
      h.span(h.kbd("↑"), h.kbd("↓"), " move"),
      h.span(h.kbd("↵"), ` ${items()[active()]?.item.page === undefined ? "run" : "open"}`),
      canGoBack() ? h.span(h.kbd("esc"), " back") : null,
      // At the page its keys opened it at, Escape closes it; elsewhere, its own keys do.
      page() === undefined || canGoBack()
        ? keys
          ? h.span.class("palette-foot-end").children(h.kbd(formatKeys(keys)), " close")
          : null
        : h.span.class("palette-foot-end").children(h.kbd("esc"), " close"),
    ];
  };

  return (h) => {
    const title = heading();
    const detail = questionDetail();
    const refused = refusal();
    return SearchList(
      h,
      {
        label: "Command palette",
        class: "palette-text",
        behind: behind(),
        heading: title ? h.div.class("palette-heading").children(title) : null,
        lead: lead(h),
        value: value(),
        onInput: type,
        fieldLabel: asking()?.question.title ?? (page() === undefined ? "Search commands, threads, and projects" : `Filter ${page()!.title}`),
        placeholder: placeholder(),
        secret: secret(),
        // While a command runs, or a reply is on its way: what is typed waits for its question, and Escape still reaches it.
        readOnly: (asking() === undefined && running() !== undefined) || replying(),
        field: (element) => {
          input = element;
        },
        detail:
          detail || refused
            ? [
                detail ? h.p.class("palette-question-detail").children(detail) : null,
                refused ? h.p.class("palette-question-detail", "tw:text-err").attr("role", "alert").children(refused) : null,
              ]
            : null,
        rows: listed(),
        empty:
          rows().length === 0 && asking() === undefined && running() === undefined
            ? query().trim() !== ""
              ? `Nothing matches “${query().trim()}”`
              : page() === undefined
                ? "Nothing to show"
                : `Nothing in ${page()!.title}`
            : undefined,
        active: active(),
        onActive: (index) => void setActive(index),
        onPick: (index) => {
          if (index >= items().length) return;
          setActive(index);
          submit();
        },
        onSubmit: submit,
        onEscape: escape,
        onClose: close,
        onKeyDown,
        footer: footer(h),
      },
      { key },
    );
  };
}

/** Search and run everything: plugins' actions, the host's commands, threads, projects. */
export default defineWebPlugin({
  id: "actions.palette",
  styles,
  requires: {
    client: Client,
    threads: Threads,
    workspace: Workspace,
    commands: Commands,
    interactions: Interactions,
    dialogs: Dialogs,
    webPlugins: WebPlugins,
    slots: Slots,
  },
  setup: (services, plugin) => {
    const { client, threads, workspace, commands, dialogs, interactions, webPlugins, slots } = services;
    const deps: Deps = {
      interactions,
      dialogs,
      slots,
      closeKeys: () => keysFor(ActionIds.palette, CLOSE_KEYS, overridesFrom(webPlugins.list())),
      after: plugin.after,
    };
    const source = (id: string, order: number, value: PaletteSource) => slots.add(PaletteSources, { id, order, ...value });
    source("palette.commands", 0, {
      label: "commands",
      items: () => [
        // Other plugins' actions: one whose `when` or `run` throws is its plugin's fault, and leaves the list.
        ...itemsWhere(slots, Actions, (action) => action.hidden !== true && (action.when?.() ?? true)).map((action): PaletteItem => {
          const keys = shownKeys(action, webPlugins.list());
          return {
            key: `action:${action.id}`,
            category: action.category,
            title: action.title,
            detail: action.detail,
            keywords: action.keywords,
            shortcut: keys === undefined ? undefined : formatKeys(keys),
            icon: action.icon,
            input: action.input,
            page: action.page,
            run: (value) => runItem(slots, Actions, action, () => action.run(value)),
          };
        }),
        // The host's commands run with the palette open, which shows the questions they ask.
        ...commands.list().map((command): PaletteItem => ({
          key: `command:${command.id}`,
          category: command.category,
          title: command.title,
          detail: command.description,
          keywords: [...(command.keywords ?? []), ...(command.category === undefined ? [] : [command.category]), command.id],
          icon: hostIcon(command),
          keepOpen: true,
          run: () => commands.run(command),
        })),
      ],
    });
    /** What a thread is doing that the person would want to know: waiting on them, or at work; archived, else when it was used. */
    const stateOf = (session: SessionInfo) =>
      waitingOn(slots.list(ThreadWaits), session.id) ??
      (threads.running().includes(session.id) ? "Working" : session.archived === true ? "Archived" : relativeTime(session.updatedAt));
    const threadItem = (session: SessionInfo, detail: string): PaletteItem => ({
      key: `session:${session.id}`,
      title: sessionTitle(session),
      detail,
      keywords: [
        workspace.projectName(session.cwd),
        folderName(session.cwd),
        session.id,
        ...(session.pinned === true ? ["pinned"] : []),
        ...(session.archived === true ? ["archived"] : []),
      ],
      current: session.id === threads.activeId(),
      icon: iconView("chat"),
      run: () => void threads.select(session.id),
    });
    const threadItems = () =>
      threads
        .list()
        .filter((session) => !isBlank(session))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((session) => threadItem(session, `${workspace.projectName(session.cwd)} · ${stateOf(session)}`));
    // What was said in them, the host's search: each thread its title doesn't already list, with the words around it.
    const searchThreads: NonNullable<PaletteSource["search"]> = async (text, { signal }) => {
      const matches = await client.channel.call(SessionChannels.search, { query: text }, { signal });
      const byId = new Map(threads.list().map((session) => [session.id, session]));
      return matches.flatMap((match) => {
        const session = byId.get(match.sessionId);
        return session === undefined ? [] : [threadItem(session, `${match.role === "user" ? "You: " : ""}${match.snippet}`)];
      });
    };
    // Threads and projects show as what is typed finds them, not among the commands; Search threads lists the threads.
    source("palette.threads", 10, { label: "threads", browse: 0, items: threadItems, searchLabel: "messages", search: searchThreads });
    source("palette.projects", 20, {
      label: "projects",
      browse: 0,
      items: () => {
        return workspace.projects().map((path) => ({
          key: `project:${path}`,
          title: workspace.projectName(path),
          detail: tildePath(path, client.info()?.home),
          keywords: [path, folderName(path)],
          icon: iconView("folder"),
          run: () => void threads.newThread(path, { inPlace: true }),
        }));
      },
    });
    // The palette while it shows: made as it opens, under this effect's run, which its closing ends. Each opening is
    // one of its own, at the action it was opened for (its subject).
    const [drawn, setDrawn] = ownSignal<((h: LiveH) => Content) | undefined>(undefined);
    const opening = memo(() => dialogOpen(dialogs.state(), DIALOG));
    effect(() => {
      const open = opening();
      if (open === undefined) return;
      const draw = untrack(() => openPalette(deps, open));
      setDrawn(() => draw);
      onCleanup(() => setDrawn(undefined));
    });
    // Closed, it draws an empty fragment: a view drawing nothing else fails once it draws again.
    slots.add(Layers, { id: DIALOG, order: 30, component: view("Palette", (h) => drawn()?.(h) ?? []) });
    slots.add(Actions, {
      id: ActionIds.palette,
      title: "Command palette",
      icon: iconView("command"),
      hidden: true,
      keys: CLOSE_KEYS,
      // Opens over any other dialog; a question the host asks keeps the screen until answered.
      global: true,
      when: () => dialogs.current() === DIALOG || interactions.open().length === 0,
      // With an action's id, opens asking for that action's value (the keymap does this for an action that needs one), or at its page:
      // afresh, as an opening of its own, when it shows already.
      run: (actionId) => {
        if (actionId !== undefined) dialogs.open(DIALOG, { subject: actionId });
        else dialogs.open(dialogs.current() === DIALOG ? undefined : DIALOG);
      },
    });
    slots.add(Actions, {
      id: ActionIds.searchThreads,
      title: "Search threads",
      category: "Thread",
      icon: iconView("search"),
      keys: "mod+p",
      global: true,
      when: () => interactions.open().length === 0,
      page: () => ({ title: "Threads", items: threadItems, search: searchThreads, searchLabel: "messages" }),
      // Its keys open the palette at its page.
      run: () => dialogs.open(DIALOG, { subject: ActionIds.searchThreads }),
    });
  },
});
