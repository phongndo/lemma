import { formatTokens } from "@lemma/client/format";
import { Models } from "@lemma/llm/web";
import type { ModelsService } from "@lemma/llm/web";
import { PromptCommands, ThreadCard, Threads } from "@lemma/threads";
import { iconView } from "@lemma/look";
import type { ThreadsService } from "@lemma/threads";
import { Notify, Slots, WebPlugins, defineWebPlugin, memo, owned, view } from "@lemma/web";
import { measuredTokens } from "./compact.ts";
import { Config } from "./config.ts";
import { lastCacheHit, percent } from "./meter.ts";
import { addSettings } from "./settings.ts";
import styles from "./meter.css?inline";

/** How far below `at` the ring starts to warn that a summary is near. */
const WARN_BEFORE = 0.1;
const RADIUS = 6;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * The thread card's context row: a ring of how full the context is, and how much of the last reply's input the cache
 * served. Each is a pass over the branch, made as the row first draws and ended as it goes: with the card closed, an
 * event costs nothing here.
 */
const makeContextRow = (threads: ThreadsService, models: ModelsService, at: () => number) =>
  view("ContextRow", (h, _props, model) => {
    const tokens = owned(model, "tokens", () => memo(() => measuredTokens(threads.branch())));
    const cacheHit = owned(model, "cacheHit", () => memo(() => lastCacheHit(threads.branch())));
    const selected = models.selected();
    if (selected === undefined) return null;
    const limit = at();
    const used = tokens();
    const hit = cacheHit();
    const share = used === undefined || selected.contextWindow === undefined ? undefined : used / selected.contextWindow;
    const window = `${selected.name}'s ${formatTokens(selected.contextWindow)} window`;
    const context =
      share === undefined
        ? `Context: not measured since the last summary or before the first reply; ${window}`
        : `Context: ${formatTokens(used!)} of ${window} (${percent(share)}), summarized at ${percent(limit)}`;
    const cache = hit === undefined ? undefined : `Cache hit: ${percent(hit)} of the last reply's input`;
    // Focusable, so its tooltip reaches a keyboard too.
    return h.div
      .class(
        "menu-item context-row",
        (share ?? 0) >= limit - WARN_BEFORE && (share ?? 0) < 1 && "context-meter-warn",
        (share ?? 0) >= 1 && "context-meter-over",
      )
      .attrs({ tabindex: "0", "data-tip": cache === undefined ? context : `${context} · ${cache}` })
      .children(
        h.span.class("menu-check").children(
          h.svg.attrs({ viewBox: "0 0 16 16", width: "14", height: "14", "aria-hidden": "true" }).children(
            h.circle.class("context-meter-track").attrs({ cx: "8", cy: "8", r: String(RADIUS) }),
            h.circle.class("context-meter-fill").attrs({
              cx: "8",
              cy: "8",
              r: String(RADIUS),
              "stroke-dasharray": `${Math.min(1, share ?? 0) * CIRCUMFERENCE} ${CIRCUMFERENCE}`,
              transform: "rotate(-90 8 8)",
            }),
          ),
        ),
        h.span.class("menu-label").children("Context"),
        h.span.class("menu-hint").children(
          share === undefined
            ? h.span.attr("aria-label", context).children("not measured yet")
            : h.span
                .attrs({
                  role: "meter",
                  "aria-label": "Context used",
                  "aria-valuemin": "0",
                  "aria-valuemax": "100",
                  "aria-valuenow": String(Math.round(share * 100)),
                  "aria-valuetext": context,
                })
                .children(percent(share)),
          hit === undefined ? null : h.span.attr("aria-label", cache).children(` · ${percent(hit)} cached`),
        ),
      );
  });

/**
 * `context.compaction`'s web half: how full the open thread's context is, as the host half measures it, against the
 * window of the selected model (where the next prompt goes) and its `at`, and how much of the last call the
 * provider's cache served, beside it. A row of the thread card (`ThreadCard`), after where the thread works. Its `at`
 * is a setting in General › Agent.
 */
export default defineWebPlugin({
  id: "context.compaction",
  config: Config,
  styles,
  requires: { threads: Threads, models: Models, slots: Slots, webPlugins: WebPlugins, notify: Notify },
  setup: ({ threads, models, slots, webPlugins, notify }, plugin) => {
    plugin.onCleanup(
      slots.add(ThreadCard, {
        id: "context",
        order: 30,
        group: "usage",
        component: makeContextRow(threads, models, () => plugin.config.at),
      }),
    );
    addSettings(slots, webPlugins, notify, plugin.id, () => plugin.config.at);
    // Sent as typed: the host half answers it (`compactAsked`).
    plugin.onCleanup(
      slots.add(PromptCommands, {
        id: "compact",
        order: 20,
        description: "Summarize the conversation so far, to free its context",
        icon: iconView("archive"),
        args: [{ name: "focus", optional: true, rest: true }],
      }),
    );
  },
});
