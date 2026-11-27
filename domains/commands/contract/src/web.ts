import type { CommandInfo } from "./commands.ts";
import { Context } from "effect";

/** A value that changes, read by calling it (`@lemma/web`'s `Accessor`): this contract needs no more of the web API. */
type Accessor<T> = () => T;

export interface CommandsService {
  /** What host plugins offer to run (`lemma commands run`). */
  readonly list: Accessor<readonly CommandInfo[]>;
  /** Runs one in the working directory and reports how it went; resolves true when it succeeded. */
  readonly run: (command: CommandInfo) => Promise<boolean>;
}

export class Commands extends Context.Service<Commands, CommandsService>()("lemma-web/Commands") {}
export { COMMANDS_CONTRACT } from "./version.ts";
