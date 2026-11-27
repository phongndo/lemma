import type { SessionEvent } from "@lemma/sessions";
import type { ThreadsService } from "@lemma/threads";
import { view } from "@lemma/web";

/** What a thread's branch has cost: its answers, its failed calls, and its summaries, as their usage priced them. */
export const branchCost = (branch: readonly SessionEvent[]): number => {
  let total = 0;
  for (const { data } of branch) {
    if (data.type === "message" || data.type === "attempt") total += "usage" in data.message ? data.message.usage.cost.total : 0;
    else if (data.type === "compaction") total += data.usage?.cost.total ?? 0;
  }
  return total;
};

/** A cost in dollars, to the cent: `$0.42`, and `under $0.01` for less. */
export const formatCost = (total: number): string => (total < 0.01 ? "under $0.01" : `$${total.toFixed(2)}`);

/** The thread card's cost row, once the thread has cost anything (a model its provider prices). */
export const makeCostRow = (threads: ThreadsService) =>
  view("CostRow", (h) => {
    const cost = branchCost(threads.branch());
    return cost > 0
      ? h.div
          .class("menu-item")
          .attr("data-tip", "What this thread's model calls have cost, as their providers price them")
          .children(
            h.span.class("menu-check", "thread-card-glyph").attr("aria-hidden", "true").children("$"),
            h.span.class("menu-label").children("Cost"),
            h.span.class("menu-hint").children(formatCost(cost)),
          )
      : null;
  });
