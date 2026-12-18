/**
 * A list of the running turns asked for (`agent.running`) and not yet answered. The host answers with what ran when it
 * was asked, so what `agent.activity` told of since is newer. `Listening`: it applies to every thread but those whose
 * turns started or ended since (`heard`). `Superseded`: a fresher list came (`subscribed`), and it applies to none.
 */
export type RunningAsk = { readonly _tag: "Listening"; readonly heard: ReadonlySet<string> } | { readonly _tag: "Superseded" };

export const asked: RunningAsk = { _tag: "Listening", heard: new Set() };

/** A turn of `sessionId`'s started or ended: what this list says of it is older. */
export const heardOf = (ask: RunningAsk, sessionId: string): RunningAsk => {
  switch (ask._tag) {
    case "Listening":
      return ask.heard.has(sessionId) ? ask : { _tag: "Listening", heard: new Set(ask.heard).add(sessionId) };
    case "Superseded":
      return ask;
  }
};

/** A fresher list came: this one says nothing new. */
export const superseded = (_ask: RunningAsk): RunningAsk => ({ _tag: "Superseded" });

/**
 * The threads running, given the answer `listed` to `ask`: as `listed` says, but for the threads heard of since it was
 * asked, which stay as `current` has them.
 */
export const applyListed = (ask: RunningAsk, current: readonly string[], listed: readonly string[]): readonly string[] => {
  switch (ask._tag) {
    case "Superseded":
      return current;
    case "Listening": {
      const { heard } = ask;
      const kept = current.filter((id) => heard.has(id) || listed.includes(id));
      const added = listed.filter((id) => !heard.has(id) && !current.includes(id));
      return added.length === 0 && kept.length === current.length ? current : [...kept, ...added];
    }
  }
};
