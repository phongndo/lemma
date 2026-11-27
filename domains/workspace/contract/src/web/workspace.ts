import type { MenuAction } from "@lemma/frame";
import { defineSlot } from "@lemma/web";
import type { Place, WorkspaceStatus } from "../workspace.ts";
import { Context } from "effect";
import type { Accessor } from "@lemma/web";
import type { ProjectSettings } from "./projects.ts";

export interface WorktreeDraft {
  readonly enabled: boolean;
  /** The branch a new worktree starts from; the current one when unset. */
  readonly base?: string;
}

/**
 * Projects and the directory the composer works in. The host's directories,
 * branches, and worktrees themselves are `WorkspaceChannels`, which any plugin
 * calls through `Client`.
 */
export interface WorkspaceService {
  /**
   * The projects of folders with threads, most recently used first, then ones added by hand; never `standaloneDir`, and
   * never a worktree: its threads are its repository's project's.
   */
  readonly projects: Accessor<readonly string[]>;
  /** Added by hand (remembered), so they are offered before they have threads. */
  readonly added: Accessor<readonly string[]>;
  readonly add: (path: string) => void;
  /** Stops listing a project until a thread starts in it or it is added again. */
  readonly remove: (path: string) => void;
  /** A project's settings (remembered in this browser); fields absent follow the defaults. */
  readonly projectSettings: (cwd: string) => ProjectSettings;
  /** Changes some of them; an undefined field, or a blank name, returns to the default. */
  readonly configureProject: (cwd: string, patch: { readonly [K in keyof ProjectSettings]?: ProjectSettings[K] | undefined }) => void;
  /** What to call the project `cwd` belongs to (`projectOf`): its name setting, else its folder's name. */
  readonly projectName: (cwd: string) => string;
  /**
   * Where a folder sits (`Place`), once known: every thread's folder is asked of the host, all at once, and again when a
   * turn there ends or `refreshPlaces` asks.
   */
  readonly place: (cwd: string) => Place | undefined;
  /** The project a folder belongs to: a worktree's is its repository's main work tree; a folder not yet placed is its own. */
  readonly projectOf: (cwd: string) => string;
  /** Asks the host again where these folders sit: a worktree removed or made again. */
  readonly refreshPlaces: (paths: readonly string[]) => Promise<void>;
  /** Where threads with no project run: a folder of the host's own (`<home>/scratch`), never listed among `projects`. */
  readonly standaloneDir: Accessor<string | undefined>;
  readonly isStandalone: (cwd: string | undefined) => boolean;
  /** Starts a thread with no project, making its folder on the host first if needed. */
  readonly newStandalone: () => Promise<void>;
  /** Starts a new chat in the folder at `input` (`~` allowed) once the host confirms it exists. */
  readonly open: (input: string) => Promise<boolean>;
  /** Where the composer works: the active session's directory, else the new chat's, else `standaloneDir`. */
  readonly workingDir: Accessor<string | undefined>;
  /** The project the working directory belongs to (`projectOf`). New threads start in it, unless told another folder (`Threads.startIn`). */
  readonly project: Accessor<string | undefined>;
  /** The working directory's status, kept fresh while connected. */
  readonly status: Accessor<WorkspaceStatus | undefined>;
  readonly setStatus: (status: WorkspaceStatus) => void;
  readonly refresh: () => Promise<void>;
  /** For a new thread in a git repository: whether it starts in a fresh worktree (the project's setting, else the remembered global one), and from which branch. */
  readonly worktree: Accessor<WorktreeDraft>;
  /** A new thread here starts in a new worktree: the draft is on, and the working directory is a checkout of a repository that is not a worktree already. */
  readonly newWorktree: Accessor<boolean>;
  readonly setWorktree: (enabled: boolean) => void;
  readonly setWorktreeBase: (base: string | undefined) => void;
  /** Whether a new worktree starts from its branch's remote version, fetched first, rather than the local one; kept in this browser. */
  readonly fromRemote: Accessor<boolean>;
  readonly setFromRemote: (on: boolean) => void;
  /** Where a new chat's session goes: a fresh worktree named from `text` when one is chosen, else undefined. Throws when git refuses. */
  readonly newChatDir: (text: string) => Promise<string | undefined>;
}

export class Workspace extends Context.Service<Workspace, WorkspaceService>()("lemma-web/Workspace") {}

/** An item in a project's menu, by the project's directory: project settings and delete are the projects page's. */
export type ProjectAction = MenuAction<string>;

export const ProjectActions = defineSlot<ProjectAction>("project.actions");

/** An item in a worktree's menu (the thread card's, the projects page's), by the worktree's path. */
export type WorktreeAction = MenuAction<string>;

/**
 * What can be done with a worktree: open a thread in it, copy its path, remove it, make it again. Shown in the menu of
 * each worktree listed, in order; an item's `when` says which worktrees it applies to.
 */
export const WorktreeActions = defineSlot<WorktreeAction>("worktree.actions");

/** Actions other plugins run by id (`slots.get(Actions, id)?.run()`), so a replacement keeps the id and what calls it keeps working. */
export const WorkspaceActionIds = { addProject: "add-project.open" } as const;
