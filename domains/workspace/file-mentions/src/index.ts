import { Effect, Schema } from "effect";
import type { FileEntry } from "@lemma/workspace";
import { HostError } from "@lemma/contracts";
import { FILE_SEARCH_LIMIT, FileChannels } from "@lemma/workspace";
import { fileView, mentionPath } from "./mentions.ts";
import { ComposerCompletions } from "@lemma/threads";
import { Client, Slots, defineWebPlugin, view } from "@lemma/web";
import type { SlotComponent } from "@lemma/web";
import { Workspace } from "@lemma/workspace/web";
import type { ComposerSuggestion } from "@lemma/threads";
import { FileTypeIcon } from "@lemma/look";

const FileMentionsConfig = Schema.Struct({
  trigger: Schema.String.pipe(Schema.check(Schema.isMinLength(1)), Schema.withDecodingDefaultType(Effect.sync(() => "@"))).annotate({
    title: "Trigger",
    description: "Typed at the start of a word, offers the project's files; picking one writes it after the trigger (@src/app.ts).",
  }),
  limit: Schema.Number.pipe(
    Schema.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: FILE_SEARCH_LIMIT })),
    Schema.withDecodingDefaultType(Effect.sync(() => 50)),
  ).annotate({
    title: "Suggestions",
    description: "At most this many in the menu.",
  }),
  folders: Schema.Boolean.pipe(Schema.withDecodingDefaultType(Effect.sync(() => true))).annotate({
    title: "Offer folders",
    description: "Folders among the files; picking one goes on completing inside it.",
  }),
});

/** Typing waits this long for a pause before asking the host, so a burst of keys sends one search. */
const PAUSE_MS = 80;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** How many icons `makeIcons` keeps: two menus' worth, so the rows shown keep theirs as typing asks again. */
const ICONS_KEPT = 2 * FILE_SEARCH_LIMIT;

/**
 * Suggestions' icons, components drawn with no props: one for each file name and kind (all the `file-icon` part
 * reads), so a row keeps its icon as typing asks again. Made in the plugin's setup, they go with it. The names used
 * least lately go past `ICONS_KEPT`, so browsing a large project does not keep one for every name it has.
 */
const makeIcons = () => {
  const icons = new Map<string, SlotComponent>();
  return (path: string, kind: FileEntry["kind"]): SlotComponent => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const key = `${kind}:${name}`;
    let found = icons.get(key);
    if (found === undefined) found = view("FileMentionIcon", (h) => FileTypeIcon(h, { path: name, kind }));
    // Last in the map is the latest used; the first goes once the map is full.
    icons.delete(key);
    icons.set(key, found);
    if (icons.size > ICONS_KEPT) icons.delete(icons.keys().next().value!);
    return found;
  };
};

const suggestion = (entry: FileEntry, query: string, trigger: string, iconOf: ReturnType<typeof makeIcons>): ComposerSuggestion => {
  const view = fileView(entry, query);
  const folder = entry.kind === "directory";
  // A folder stays open, quoted or not (`@src/`, `@"my notes/`), to go on typing inside it.
  const written = mentionPath(folder ? `${entry.path}/` : entry.path, { open: folder });
  return {
    key: `${entry.kind}:${entry.path}`,
    label: view.label,
    detail: view.detail,
    matches: view.matches,
    detailMatches: view.detailMatches,
    // The `file-icon` part: by type with the `file-icons` plugin, plain without.
    icon: iconOf(entry.path, entry.kind),
    insert: `${trigger}${written}`,
    partial: folder,
  };
};

/**
 * Mentions of the project's files in the prompt: a `ComposerCompletions`
 * source searching the working directory through the host's file search
 * (`files.search`). The mention is the path as text, relative to the thread's
 * directory, which the agent reads like any path the prompt names. A folder
 * typed before the last `/` that exists narrows the search to it.
 */
export default defineWebPlugin({
  id: "workspace.file-mentions",
  config: FileMentionsConfig,
  requires: { client: Client, workspace: Workspace, slots: Slots },
  setup: ({ client, workspace, slots }, plugin) => {
    const { trigger, limit, folders } = plugin.config;
    const iconOf = makeIcons();
    slots.add(ComposerCompletions, {
      id: "file-mentions",
      order: 100,
      trigger,
      label: "Files",
      suggest: async (typed, { signal }) => {
        // Read before any await, so the composer asks again when they change: another project, a reconnect.
        const cwd = workspace.workingDir();
        const connected = client.connected();
        const query = typed.replace(/^\.\//, "");
        if (query !== "") await pause(PAUSE_MS, signal);
        if (cwd === undefined || !connected) throw new Error("Waiting for the host…");
        signal.throwIfAborted();
        const options = { limit, ...(folders ? {} : { kind: "file" as const }) };
        // `src/ap` looks for `ap` inside `src` when there is such a folder; otherwise the whole of it is fuzzy.
        const slash = query.lastIndexOf("/");
        const inFolder =
          slash > 0
            ? await client.channel
                .call(FileChannels.search, { cwd, query: query.slice(slash + 1), ...options, within: query.slice(0, slash) })
                .catch((error: unknown) => {
                  if (error instanceof HostError && error.code === "NotFound") return undefined;
                  throw error;
                })
            : undefined;
        const result = inFolder ?? (await client.channel.call(FileChannels.search, { cwd, query, ...options }));
        return {
          suggestions: result.entries.map((entry) => suggestion(entry, query, trigger, iconOf)),
          note: result.indexing === true ? "Still reading the project: some files may be missing" : undefined,
        };
      },
    });
  },
});
