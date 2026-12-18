import { AgentChannels } from "@lemma/agent";
import { HostError } from "@lemma/contracts";
import type { ClientService } from "@lemma/web";
import { createOps } from "@lemma/web/ops";
import { DelegateChannels } from "./channels.ts";

/**
 * Whether `error` says the host serves no channel `id`, as when its plugin is off there. The transport says so with
 * `NotFound` naming the channel. A domain's own `NotFound` names the channel too when it names nothing else, so the
 * message tells them apart, as the CLI's `refined` does.
 */
export const notServed = (error: unknown, id: string): boolean =>
  error instanceof HostError && error.code === "NotFound" && error.subject === id && error.message === `No channel "${id}"`;

/** The web half's Stop, per agent. Make it in the plugin's setup: its state ends with the plugin. */
export interface Stops {
  /** Whether a stop of `sessionId` runs now, read as an accessor. */
  readonly stopping: (sessionId: string) => boolean;
  /**
   * Stops `sessionId` with `delegate.stop`, or with `agent.cancel` when the host serves no `delegate.stop` (its host half
   * off). A press while that agent's stop runs does nothing. Any other failure rejects, and cancels nothing.
   */
  readonly stop: (sessionId: string) => Promise<void>;
}

export const createStops = (call: ClientService["channel"]["call"]): Stops => {
  const stops = createOps<string>();
  const stopping = (sessionId: string) => stops.of(sessionId)?._tag === "Running";
  return {
    stopping,
    stop: async (sessionId) => {
      if (stopping(sessionId)) return;
      await stops.run(sessionId, undefined, async () => {
        try {
          await call(DelegateChannels.stop, { sessionId });
        } catch (error) {
          if (!notServed(error, DelegateChannels.stop.id)) throw error;
          await call(AgentChannels.cancel, { sessionId });
        }
      });
    },
  };
};
