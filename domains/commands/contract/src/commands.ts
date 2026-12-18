import { Context, Data, Effect, Schema, Stream } from "effect";
import { Event, Registry } from "@lemma/core";
import type { Awaitable, Events } from "@lemma/core";
import { defineChannel, errorCheck, eventFeed, serveChannel, withdrawnFrom } from "@lemma/contracts";
import type { Channel } from "@lemma/contracts";
import { InteractionOrigin } from "@lemma/contracts";

/** Where a command runs: the client's working directory and, when it has one open, its session. */
export const CommandContext = Schema.Struct({
  cwd: Schema.String,
  sessionId: Schema.optional(Schema.String),
});
export type CommandContext = typeof CommandContext.Type;

/** A command as clients list it. */
export const CommandInfo = Schema.Struct({
  /** Namespaced by area: `host.reload`, `workspace.checkout`. */
  id: Schema.String,
  /** Imperative, ending in `…` when the command asks for more. */
  title: Schema.String,
  /** Groups commands in a palette: `Host`, `Git`. */
  category: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  /** Extra words a search should match. */
  keywords: Schema.optional(Schema.Array(Schema.String)),
  /** The plugin that added it. */
  source: Schema.String,
});
export type CommandInfo = typeof CommandInfo.Type;

export const CommandResult = Schema.Struct({
  /** What happened, for the client to show. */
  message: Schema.optional(Schema.String),
});
export type CommandResult = typeof CommandResult.Type;

/**
 * `NotFound`: no command has the id. `Cancelled`: the person dismissed one of
 * its questions. `Withdrawn`: the command was removed while it ran, as when
 * the plugin that added it stopped or was replaced, which stopped it;
 * running it again reaches a replacement, if there is one. `Failed`: anything
 * else the command failed with.
 */
export class CommandError extends Data.TaggedError("CommandError")<{
  readonly command: string;
  readonly reason: "NotFound" | "Failed" | "Cancelled" | "Withdrawn";
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** Whether `error` is a `CommandError`, with `reason` when one is given: thrown in the host, or received by a client. */
export const isCommandError = errorCheck<CommandError>("CommandError");

/**
 * An action a person can run from any client: the web app's palette, `lemma commands run`.
 * A command that needs input asks for it with `Interaction`, so every client
 * that can answer questions can run it.
 */
export interface Command extends Omit<CommandInfo, "source"> {
  /** Returns its result, a promise of it, or an Effect (`Awaitable`), so a plugin written with promises adds one too. */
  readonly run: (context: CommandContext) => Awaitable<CommandResult | void, unknown>;
}

/**
 * The commands clients list and run: `PluginContext.add(Commands, command)`. A command belongs to the plugin that added
 * it and leaves with it; an id is one plugin's at a time (another adding it fails `Conflict`), and a plugin's
 * replacement takes over its ids. `CommandRunner` lists and runs them.
 *
 * @composition all commands, one per id (another plugin adding an id fails `Conflict`); a command whose `run` fails
 * reports its failure to whoever ran it.
 */
export const Commands = Registry.make<Command>("lemma/commands", {
  key: (command) => command.id,
  unique: true,
  check: (value) => {
    const command = value as Partial<Command> | null;
    if (typeof command !== "object" || command === null || typeof command.id !== "string" || command.id === "") return "A command needs an id";
    if (typeof command.title !== "string") return `Command "${command.id}" needs a title`;
    return typeof command.run === "function" ? undefined : `Command "${command.id}" needs a run function`;
  },
});

/** Every command (`CommandRunner.list`), published by its provider whenever one is added or removed, once that is live. */
export const CommandsChanged = Event.make<{ readonly commands: readonly CommandInfo[] }>("lemma/commands.changed");

/**
 * Lists and runs what `Commands` holds. Its provider publishes `CommandsChanged`, and serves it to clients as
 * `CommandChannels` (`serveCommands`).
 */
export class CommandRunner extends Context.Service<
  CommandRunner,
  {
    /** Sorted by category, then title. */
    readonly list: Effect.Effect<readonly CommandInfo[]>;
    /**
     * Runs the command as part of the lifetime of the plugin that added it
     * (`Registries.run`), where what it does finds that plugin in
     * `Admitted` (what that defers: `ChangeReport`). When the command is
     * removed while it runs, as when that plugin stops or is replaced, it
     * stops at once and fails `Withdrawn`. Interruption stays interruption;
     * every failure becomes a `CommandError`.
     */
    readonly run: (id: string, context: CommandContext) => Effect.Effect<CommandResult, CommandError>;
  }
>()("lemma/CommandRunner") {}

/**
 * What clients call on `CommandRunner`, served by its provider (`serveCommands`).
 * A refused run fails with its `CommandError`'s reason as the code
 * (`NotFound`, `Cancelled`, `Failed`) and the command's id as the subject.
 */
export const CommandChannels = {
  list: defineChannel({
    kind: "call",
    id: "commands.list",
    access: "read",
    title: "Commands",
    description: "Every command clients can run, by category then title",
    payload: Schema.Void,
    success: Schema.Array(CommandInfo),
    repeatable: true,
  }),
  /**
   * Answers when the command ends, and interrupting the call (a client that
   * leaves) interrupts the command, as does its provider leaving (stopping or
   * reloading) or the command being removed (`Commands.run`): the call then
   * fails `Withdrawn` either way, and running it again reaches a replacement,
   * if there is one. It is not `repeatable`: a command run twice need not do
   * what it does once (`host.toggle-plugin` flips the plugin back), and it may
   * ask the person again. It runs in `cwd`, the host's when absent; its questions
   * carry `origin` as their `InteractionOrigin`, so the client that ran it can
   * tell them from others'. It declares `change`, the most a command does
   * (`host.toggle-plugin`, `llm.logout`): no credential crosses it, as a
   * command answers with how it ended, not what it read.
   */
  run: defineChannel({
    kind: "call",
    id: "commands.run",
    access: "change",
    title: "Run command",
    description: "Runs a command in `cwd` (default: the host's) and answers when it ends; its questions carry `origin`",
    payload: Schema.Struct({
      id: Schema.String,
      cwd: Schema.optional(Schema.String),
      sessionId: Schema.optional(Schema.String),
      origin: Schema.optional(Schema.String),
    }),
    success: CommandResult,
  }),
  /**
   * Every command now, then the whole list again after each registration or
   * removal (`CommandsChanged`; see `eventFeed`). The first list says the
   * stream is live and resyncs a client that reconnects. Each list is whole,
   * so a client keeps the last it received, which is current once the
   * commands stop changing. Lists are published after the change they
   * report, so one from changes made just as the stream opened can follow the
   * first though older than it, the current list then following. A client
   * that falls behind receives the latest, skipping the ones in between, and
   * never holds back the commands.
   */
  changes: defineChannel({
    kind: "stream",
    id: "commands.changes",
    access: "read",
    title: "Command changes",
    description: "Every command now, then the whole list again whenever one is added or removed",
    payload: Schema.Void,
    success: Schema.Array(CommandInfo),
  }),
};

/** What a client's `commands.changes`, and its source, hold: the latest list (see `eventFeed`). */
const FEED = { buffer: 1 };

/**
 * `CommandChannels` served from `commands`: what a provider of `CommandRunner` adds
 * to `Channels`, each with `PluginContext.add`. A run naming no `cwd` runs in
 * `defaults.cwd`, the host's (`Paths`).
 */
export const serveCommands = (
  commands: Context.Service.Shape<typeof CommandRunner>,
  events: Context.Service.Shape<typeof Events>,
  defaults: { readonly cwd: string },
): readonly Channel[] => [
  serveChannel(CommandChannels.list, () => commands.list),
  // A command can wait on a question for good: it stops when the provider leaves rather than hold that up. One stopped
  // because it was removed (`Withdrawn`) ends as the call's withdrawal too, so a client sees one withdrawal.
  serveChannel(CommandChannels.run, ({ id, cwd, sessionId, origin }, { left }) => {
    const run = commands.run(id, { cwd: cwd ?? defaults.cwd, ...(sessionId === undefined ? {} : { sessionId }) }).pipe(
      Effect.catchIf(
        (error) => error.reason === "Withdrawn",
        () => Effect.fail(withdrawnFrom(CommandChannels.run.id, "call")),
      ),
    );
    return Effect.raceFirst(origin === undefined ? run : Effect.provideService(run, InteractionOrigin, origin), left);
  }),
  serveChannel(CommandChannels.changes, () =>
    eventFeed(commands.list, [Stream.map(events.stream(CommandsChanged, FEED), (changed) => changed.commands)], FEED.buffer),
  ),
];
