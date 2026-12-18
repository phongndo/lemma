import type { SessionInfo, SessionMarks } from "@lemma/sessions";
import { formatKeys } from "@lemma/web/keys";
import { loadJson, recordOf, save } from "@lemma/web/storage";
import { ActionIds, Actions, shownKeysOf } from "@lemma/actions";
import { Threads, SidebarRowPart } from "@lemma/threads";
import { inDesktop, Layout, SidebarActions, SidebarRegion } from "@lemma/frame";
import { Workspace } from "@lemma/workspace/web";
import { Slots, WebPlugins, defineWebPlugin, effect, memo, on, ownSignal, untrack, view } from "@lemma/web";
import type { Action } from "@lemma/actions";
import type { Content, LiveH, SlotItem } from "@lemma/web";
import { CommandIcon, PenSquareIcon, SearchIcon, iconView } from "@lemma/look";
import { createNow } from "@lemma/web/now";
import { afterArchiving, draftRows, flagsOf, nestedAgents, nextNeeding, sections, stepFrom, transitioned } from "./list.ts";
import type { Flags, Marks } from "./list.ts";
import { makeThreadRow } from "./row.ts";
import styles from "./sidebar.css?inline";

const MARKS_KEY = "lemma.frame.sidebar.marks";

import { HeadButton, makeSidebar } from "./sidebar.ts";
import type { Deps } from "./sidebar.ts";
const isTimes = recordOf((item): item is number => typeof item === "number");
const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** The marks kept, as far as they read: kept before threads had an order, they have none. */
const loadMarks = (): Marks => {
  const kept = loadJson<Record<string, unknown>>(
    MARKS_KEY,
    {},
    recordOf((_): _ is unknown => true),
  );
  return {
    archivedAt: isTimes(kept.archivedAt) ? kept.archivedAt : {},
    unarchivedAt: isTimes(kept.unarchivedAt) ? kept.unarchivedAt : {},
    pinnedOrder: isIds(kept.pinnedOrder) ? kept.pinnedOrder : [],
    activeOrder: isIds(kept.activeOrder) ? kept.activeOrder : [],
  };
};

/**
 * Every thread down the sidebar, as T3 Code lists them, in two kinds: the active ones (pinned first, then the newest
 * made or unarchived on top, a running one staying put), each a card with its project, state, title, and branch; and
 * the archived ones, folded away below. A card under the pointer archives it in a click (an archived one unarchives).
 * Search narrows the list by title and project.
 */
export default defineWebPlugin({
  id: "frame.sidebar",
  styles,
  requires: {
    threads: Threads,
    slots: Slots,
    webPlugins: WebPlugins,
    layout: Layout,
    workspace: Workspace,
  },
  setup: ({ threads, slots, webPlugins, layout, workspace }, plugin) => {
    // Times tick once a second while a turn runs (its time shows), else once a minute.
    const now = createNow(() => (threads.running().length > 0 ? 1000 : 60_000));

    const [marks, setMarksRaw] = ownSignal<Marks>(loadMarks());
    const setMarks = (next: Marks) => {
      if (next === untrack(marks)) return;
      setMarksRaw(next);
      save(MARKS_KEY, JSON.stringify(next));
    };
    // Threads pinned, archived, and back again, here or anywhere (their menu, another window), take their places in the
    // order; gone ones' marks go with them.
    let flags: ReadonlyMap<string, Flags> | undefined;
    effect(() => {
      if (!threads.loaded()) return;
      const now = flagsOf(threads.list());
      const was = flags ?? now;
      flags = now;
      setMarks(transitioned(untrack(marks), was, now, Date.now()));
    });
    const lists = memo(() => sections(threads.list(), marks()));
    const agents = memo(() => nestedAgents(threads.list()));
    /** The threads ⌘1 … ⌘9 and stepping go through: as listed, pinned first, the archived not among them. */
    const order = () => [...lists().pinned, ...lists().active];
    // While ⌘ is held alone (`onHold`), the first nine show the keys that go to them.
    const [holding, setHolding] = ownSignal<Readonly<Record<number, string>>>({});
    const shortcuts = memo((): ReadonlyMap<string, string> => {
      const keys = holding();
      if (Object.keys(keys).length === 0) return new Map();
      return new Map(
        order()
          .slice(0, 9)
          .flatMap((session, index) => {
            const binding = keys[index + 1];
            return binding === undefined ? [] : [[session.id, formatKeys(binding)] as const];
          }),
      );
    });
    /** The new thread shown, when it was a draft as it was opened: it stays among the drafts while it shows. */
    const held = memo(
      on(threads.activeId, (id) =>
        id !== undefined && threads.drafts().has(id) && threads.list().find((session) => session.id === id)?.lastSeq === 0 ? id : undefined,
      ),
    );
    const drafts = memo(() => draftRows(threads.list(), (id) => threads.drafts().has(id), threads.activeId(), held()));

    const attention = (id: string) => threads.attention().get(id);

    // Where each thread works: its project (a worktree's is its repository's), and the branch its folder has checked out.
    const place = (cwd: string) => {
      const known = workspace.place(cwd);
      return {
        project: workspace.isStandalone(cwd) ? "No project" : workspace.projectName(cwd),
        ...(known?.branch === undefined || known.branch === null ? {} : { branch: known.branch }),
        worktree: known?.worktree === true,
      };
    };

    // Archiving the thread shown goes on to the next one; one unarchived goes to the top (`transitioned`).
    const archive = async (session: SessionInfo): Promise<void> => {
      if (session.archived === true) return;
      const shown = threads.activeId() === session.id;
      const next = shown ? afterArchiving(order(), session.id) : undefined;
      const marking = threads.mark(session.id, { archived: true });
      if (shown) void (next !== undefined ? threads.select(next) : threads.newThread(workspace.projectOf(session.cwd)));
      await marking;
    };
    const unarchive = (session: SessionInfo) => void threads.mark(session.id, { archived: false });
    const pin = (session: SessionInfo, pinned: boolean) => void threads.mark(session.id, { pinned });
    const drop = async (session: SessionInfo, next: Marks, change: SessionMarks | undefined): Promise<void> => {
      setMarks(next);
      if (change === undefined) return;
      if (change.archived === true) return archive(session);
      await threads.mark(session.id, change);
    };

    const keysOf = (id: string) => shownKeysOf(slots, webPlugins.list(), id);
    const byId = memo(() => new Map(threads.list().map((session) => [session.id, session])));
    const deps: Deps = {
      threads,
      slots,
      layout,
      now,
      lists,
      sessionOf: (id) => byId().get(id),
      agents,
      attention,
      place,
      archive: (session) => void archive(session),
      unarchive,
      pin,
      archivedAt: (id) => marks().archivedAt[id],
      drafts,
      drop,
      marks,
      shortcut: (id) => shortcuts().get(id),
      keysOf,
    };
    slots.add(SidebarRegion, { id: "sidebar", phase: "default", component: makeSidebar(deps, plugin) });
    slots.add(SidebarRowPart, { id: "sidebar.row", phase: "default", component: makeThreadRow(plugin) });

    /** Runs another plugin's action: what it throws, or what its promise rejects with, is that plugin's fault, as the keymap has it. */
    const runAction = (found: SlotItem<Action>) => {
      const fail = (error: unknown) => slots.fail(Actions, found, error);
      try {
        const result: unknown = found.run();
        if (typeof (result as PromiseLike<unknown> | undefined)?.then === "function") (result as PromiseLike<unknown>).then(undefined, fail);
      } catch (error) {
        fail(error);
      }
    };
    // Its head's buttons, across from the toggle: the palette, search in the palette's thread search, and a new thread.
    const actionButton = (id: string, order: number, label: string, action: string, icon: (h: LiveH) => Content) =>
      slots.add(SidebarActions, {
        id,
        order,
        component: view<{ readonly onPick: () => void }>("SidebarAction", (h, props) => {
          const found = slots.get(Actions, action);
          return found === undefined ? null : HeadButton(h, { label, keys: keysOf(action), run: () => runAction(found), onPick: props.onPick }, icon(h));
        }),
      });
    actionButton("sidebar.palette", 5, "Command palette", ActionIds.palette, CommandIcon);
    actionButton("sidebar.search", 10, "Search threads", ActionIds.searchThreads, SearchIcon);
    const newThread = plugin.action("start a new thread", () => threads.newThread());
    slots.add(SidebarActions, {
      id: "sidebar.new-thread",
      order: 20,
      component: view<{ readonly onPick: () => void }>("SidebarNewThread", (h, props) =>
        HeadButton(h, { label: "New thread", keys: keysOf("thread.new-chat"), run: newThread, onPick: props.onPick, newThread: true }, PenSquareIcon(h)),
      ),
    });

    // Moving through the threads and archiving them, from the keyboard and the palette; Settings › Keyboard rebinds these.
    const add = (id: string, order: number, action: Omit<Action, "category">) => slots.add(Actions, { id, order, category: "Thread", ...action });
    const step = (by: number) => () => {
      const next = stepFrom(order(), threads.activeId(), by);
      if (next !== undefined) void threads.select(next);
    };
    // The keys a browser keeps for its tabs: in the desktop app only (`inDesktop`), where a web page hands them on too (`inPages`).
    add("sidebar.next-thread", 20, { title: "Next thread", ...(inDesktop ? { keys: "mod+shift+]" } : {}), whileTyping: true, inPages: true, run: step(1) });
    add("sidebar.previous-thread", 21, {
      title: "Previous thread",
      ...(inDesktop ? { keys: "mod+shift+[" } : {}),
      whileTyping: true,
      inPages: true,
      run: step(-1),
    });
    // mod+1 … mod+9: the thread at that place in the list, pinned ones first.
    for (let at = 1; at <= 9; at++)
      add(`sidebar.thread-${at}`, 30 + at, {
        title: `Go to thread ${at}`,
        keys: `mod+${at}`,
        whileTyping: true,
        inPages: true,
        hidden: true,
        when: () => order().length >= at,
        run: () => void threads.select(order()[at - 1]!.id),
        onHold: (binding) => {
          const { [at]: _, ...rest } = holding();
          setHolding(binding === undefined ? rest : { ...rest, [at]: binding });
        },
      });
    add("sidebar.archive-thread", 22, {
      title: "Archive or unarchive thread",
      detail: "Archived, it goes below and the next thread shows; unarchived, it goes back on top",
      icon: iconView("archive"),
      keys: "mod+alt+a",
      whileTyping: true,
      when: () => {
        const session = threads.active();
        return session !== undefined && session.lastSeq > 0;
      },
      run: () => {
        const session = threads.active();
        if (session === undefined) return;
        if (session.archived === true) unarchive(session);
        else void archive(session);
      },
    });
    /**
     * The thread that needs the person `by` places on, going round: one listed that waits on them or failed or finished
     * unseen (`Threads.attention`), or an agent under one that waits on them (a finished agent does not: its thread goes
     * on with what it did).
     */
    const needing = (by: 1 | -1) => {
      const nested = new Set<string>();
      const listed = order().flatMap((session) => {
        const under = (agents().get(session.id) ?? []).map((row) => row.session);
        for (const agent of under) nested.add(agent.id);
        return [session, ...under];
      });
      return nextNeeding(listed, threads.activeId(), by, (session) => {
        const state = attention(session.id)?.state;
        return state === "waiting" || (!nested.has(session.id) && (state === "done" || state === "failed"));
      });
    };
    const goNeeding = (by: 1 | -1) => () => {
      const next = needing(by);
      if (next !== undefined) void threads.select(next);
    };
    // Alt+Shift+↓ and ↑, as Slack and Discord step through what is unread. In a text field they stay its own (on macOS
    // they select to a paragraph's end), whether or not a thread needs you.
    add("sidebar.next-needing", 23, {
      title: "Next thread that needs you",
      keywords: ["waiting", "unread", "done", "input", "approval", "attention"],
      keys: "alt+shift+arrowdown",
      when: () => needing(1) !== undefined,
      run: goNeeding(1),
    });
    add("sidebar.previous-needing", 24, {
      title: "Previous thread that needs you",
      keywords: ["waiting", "unread", "done", "input", "approval", "attention"],
      keys: "alt+shift+arrowup",
      when: () => needing(-1) !== undefined,
      run: goNeeding(-1),
    });
  },
});
