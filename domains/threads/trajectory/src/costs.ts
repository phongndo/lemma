import { formatTokens } from "@lemma/client/format";
import { latestRequest, pluginShares, trajectory } from "@lemma/sessions";
import type { PluginShare, SessionEvent, TrajectoryRequest } from "@lemma/sessions";
import { PluginTabs, PluginsFacts } from "@lemma/settings";
import type { ThreadsService } from "@lemma/threads";
import { view } from "@lemma/web";
import type { Content, LiveH, SlotsService } from "@lemma/web";
import { plural } from "@lemma/web/format";

/** Characters as tokens, roughly: four to a token. */
const tokens = (chars: number) => `≈${formatTokens(Math.ceil(chars / 4))}`;

const CACHE_NOTE =
  "Tokens are estimated at four characters each. A provider caches a prompt up to its first change, so a part that changed since the request before costs the cache of everything after it.";

interface Latest {
  readonly request: TrajectoryRequest;
  /** The branch's first request, where everything is new. */
  readonly first: boolean;
  readonly shares: readonly PluginShare[];
}

const latestOf = (branch: readonly SessionEvent[]): Latest | undefined => {
  const turns = trajectory(branch);
  const request = latestRequest(turns);
  if (request === undefined) return undefined;
  const requests = turns.reduce((count, turn) => count + turn.steps.filter((step) => step.request !== undefined).length, 0);
  return { request, first: requests === 1, shares: pluginShares(request) };
};

/**
 * What each plugin costs in the open thread's latest request, on the Plugins page: a line of its summary (the
 * request's size, and how many of its parts changed since the request before), and a Cost tab for each plugin that
 * put something in it (its sections and tools, their size, and which changed). Worked out when the page asks, once a
 * branch, rather than as the thread streams.
 */
export function addCosts(threads: ThreadsService, slots: SlotsService): void {
  let cached: { readonly branch: readonly SessionEvent[]; readonly latest: Latest | undefined } | undefined;
  const latest = (): Latest | undefined => {
    const branch = threads.branch();
    if (cached?.branch !== branch) cached = { branch, latest: latestOf(branch) };
    return cached.latest;
  };
  const shareOf = (id: string) => latest()?.shares.find((share) => share.source === id);

  slots.add(PluginsFacts, {
    id: "trajectory.latest-request",
    label: "Latest request",
    tip: `The open thread's latest request: its system prompt and tools. Each plugin's share is in its Cost tab. ${CACHE_NOTE}`,
    value: () => {
      const found = latest();
      if (found === undefined) return undefined;
      const size = found.shares.reduce((sum, share) => sum + share.systemChars + share.toolChars, 0);
      const changed = found.shares.reduce((sum, share) => sum + share.changed.length, 0);
      return `${tokens(size)} tokens of prompt and tools; ${found.first ? "the first" : changed === 0 ? "nothing changed" : `${plural(changed, "part")} changed`}`;
    },
  });

  const CostTab = view<{ readonly plugin: { readonly id: string } }>("TrajectoryCost", (h, props) => {
    const found = latest();
    const share = found?.shares.find((each) => each.source === props.plugin.id);
    return found === undefined || share === undefined ? null : Cost(h, found, share);
  });

  slots.add(PluginTabs, {
    id: "trajectory.cost",
    order: 25,
    label: (plugin, kind) => (kind === "host" && shareOf(plugin.id) !== undefined ? "Cost" : undefined),
    component: CostTab,
  });
}

function Cost(h: LiveH, latest: Latest, share: PluginShare): Content {
  const parts = [
    ...latest.request.sections
      .filter((section) => section.source === share.source)
      .map((section) => ({ name: section.id, kind: "section", chars: section.chars, changed: section.changed })),
    ...latest.request.tools
      .filter((tool) => tool.source === share.source)
      .map((tool) => ({ name: tool.name, kind: "tool", chars: tool.chars, changed: tool.changed })),
  ];
  return h.div
    .class("trj-cost")
    .children(
      h.p(
        `In the open thread's latest request: ${tokens(share.systemChars)} tokens of system prompt and ${tokens(share.toolChars)} of tools${latest.first ? ", all of it new in the thread's first request." : "."}`,
      ),
      h.table(
        h.thead(h.tr(h.th("Part"), h.th("Kind"), h.th.class("trj-num").children("Tokens"), h.th("Since the request before"))),
        h.tbody(
          parts.map((part) =>
            h.tr(
              h.td(part.name),
              h.td.class("trj-muted").children(part.kind),
              h.td.class("trj-num").children(tokens(part.chars)),
              h.td.class((!part.changed || latest.first) && "trj-muted").children(latest.first ? "new" : part.changed ? "changed" : "unchanged"),
            ),
          ),
        ),
      ),
      h.p.class("trj-muted").children(CACHE_NOTE),
    );
}
