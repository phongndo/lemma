import { formatDuration, formatTokens } from "@lemma/client/format";
import type { CheckCredit, HandlerCredit } from "@lemma/contracts";
import type { RequestRestart, TrajectoryStep, TrajectoryToolRun, TurnEndReason } from "@lemma/sessions";
import type { Content, LiveH } from "@lemma/web";
import type { One } from "./state.ts";
import { clockTime } from "@lemma/web/format";
import { inputTokens } from "./scale.ts";

/** How the details panel draws a titled section and a list of facts, shared with it. */
export interface PipelineParts {
  readonly Section: (h: LiveH, props: { title: string; children: Content; aside?: Content }) => One;
  readonly Facts: (h: LiveH, rows: readonly (readonly [string, One | undefined])[]) => One;
}

const ms = (value: number) => (value < 10 ? value.toFixed(2) : value.toFixed(0));

/** Why a turn ended, as the Pipeline says it. */
const ENDED: Readonly<Record<TurnEndReason, string>> = {
  done: "Then it stopped",
  "max-steps": "Then it ended: out of steps",
  cancelled: "Then it was cancelled",
  error: "Then it ended in an error",
};

/** A hook's handlers in the order they ran: each one's own time, and what it changed. */
function Handlers(h: LiveH, props: { handlers: readonly HandlerCredit[] | undefined; none: string }): One {
  if (!props.handlers?.length) return h.p.class("trj-desc").children(props.none);
  return h.table
    .class("dt-table", "trj-pipeline")
    .attr("aria-label", "Handlers")
    .children(
      h.thead(h.tr(h.th("Plugin"), h.th.class("dt-num").children("Own ms"), h.th("What it did"))),
      h.tbody(
        props.handlers.map((handler) =>
          h.tr(
            h.td.class("trj-source").children(handler.source),
            h.td.class("dt-num").children(ms(handler.ms)),
            h.td(
              (handler.changed?.length ?? 0) > 0 || handler.answered || handler.failed
                ? [
                    ...(handler.changed ?? []).map((change) => h.span.class("trj-change").children(change)),
                    handler.answered ? h.span.class("trj-change").children("answered itself") : null,
                    handler.failed ? h.span.class("trj-change", "trj-error").children("failed") : null,
                  ]
                : h.span.class("dt-muted").children("passed it on"),
            ),
          ),
        ),
      ),
    );
}

/** Checks a result passed or was stopped by (a tool call's guards), in order. */
function Checks(h: LiveH, props: { checks: readonly CheckCredit[] | undefined; none: string }): One {
  if (!props.checks?.length) return h.p.class("trj-desc").children(props.none);
  return h.table
    .class("dt-table", "trj-pipeline")
    .attr("aria-label", "Guards")
    .children(
      h.thead(h.tr(h.th("Plugin"), h.th.class("dt-num").children("ms"), h.th("Decision"))),
      h.tbody(
        props.checks.map((check) =>
          h.tr(
            h.td.class("trj-source").children(check.source),
            h.td.class("dt-num").children(ms(check.ms)),
            h.td.class(!check.allowed && "trj-error").children(check.allowed ? "allowed" : `denied: ${check.reason ?? "no reason given"}`),
          ),
        ),
      ),
    );
}

/** Why a request declared its system prompt and tools afresh (`RequestRestart`), as the pipeline says it. */
const RESTARTS: Record<RequestRestart, string> = {
  start: "the thread had no request to continue",
  compaction: "a compaction replaced the start of its history",
  edit: "a plugin changed what the model sees of earlier events",
  model: "it asks another model",
  tools: "it declares a tool the one before did not",
};

/**
 * What shaped a model call and what came of it, from the log: the compactions its request made, the prompt updates it
 * told, the request's handlers
 * (`AgentRequestHook`), the attempts that failed (in earlier steps too, each asked again in a step of its own) and when
 * each was asked again, the answer, what `AgentContinueHook` decided, and what the turn then did. Each is drawn with
 * the details panel's `h`.
 */
export function createPipeline({ Section, Facts }: PipelineParts) {
  function StepPipeline(h: LiveH, props: { step: TrajectoryStep }): One {
    const step = props.step;
    const attempts = [...step.earlier, ...step.attempts];
    const askedAgain = step.response === undefined && step.attempts.at(-1)?.retry?.reason === "failure";
    /** What the turn did after the step, or, while it runs, what the hook decided. */
    const then = (() => {
      const after = step.after;
      if (after?.kind === "end") return ENDED[after.reason];
      if (after?.kind === "step") return step.decision?.result === "stop" ? "Then it went on, for prompts placed meanwhile" : "Then it went on";
      return step.decision === undefined ? undefined : step.decision.result === "continue" ? "It goes on" : "It stops";
    })();
    const response = step.response;
    const decision = step.decision;
    const restart = step.request?.restart;
    return h.div.class("trj-pipeline-steps").children(
      step.compactions.length > 0
        ? Section(h, {
            title: "Compaction",
            aside: "before the request",
            children: step.compactions.map((compaction) =>
              Facts(h, [
                ["By", h.span.class("trj-source").children(compaction.source)],
                ["Replaced", `${formatTokens(compaction.tokensBefore)} tokens of history`],
                ["Summary", `${compaction.summary.length.toLocaleString()} chars`],
                [
                  "Cost",
                  compaction.usage === undefined
                    ? undefined
                    : `${formatTokens(inputTokens(compaction.usage))} in · ${formatTokens(compaction.usage.output)} out`,
                ],
                ["At", clockTime(compaction.at)],
              ]),
            ),
          })
        : null,
      step.promptUpdates.length > 0
        ? Section(h, {
            title: "Prompt update",
            aside: "told, not rewritten",
            children: step.promptUpdates.map((update) =>
              Facts(h, [
                [
                  "Sections",
                  update.sections.length === 0
                    ? undefined
                    : update.sections.map((section) => `${section.id}${section.text === "" ? " (removed)" : ""} · ${section.source}`).join(", "),
                ],
                [
                  "Tools",
                  update.unavailable === undefined
                    ? undefined
                    : update.unavailable.length === 0
                      ? "every tool available again"
                      : `unavailable: ${update.unavailable.join(", ")}`,
                ],
                ["At", clockTime(update.at)],
              ]),
            ),
          })
        : null,
      Section(h, {
        title: "Request",
        aside: "AgentRequestHook",
        children: [
          restart ? h.p.class("trj-desc").children(`It declared its system prompt and tools afresh: ${RESTARTS[restart]}.`) : null,
          Handlers(h, { handlers: step.request?.handlers, none: "No plugin changed the request." }),
        ],
      }),
      Section(h, {
        title: "Model",
        ...(attempts.length === 0 ? {} : { aside: `${attempts.length} failed first` }),
        children: [
          ...attempts.map((attempt) =>
            Facts(h, [
              ["Failed", attempt.message.errorMessage ?? attempt.message.stopReason],
              ["Kind", attempt.failure?.kind],
              ["Took", formatDuration(attempt.timing.endedAt - attempt.timing.startedAt)],
              [
                "Asked again",
                attempt.retry === undefined
                  ? undefined
                  : `${attempt.retry.reason === "restart" ? "after a restart" : `attempt ${attempt.retry.attempt}`} at ${clockTime(attempt.retry.at)}`,
              ],
            ]),
          ),
          response
            ? Facts(h, [
                ["Answered", `${response.message.provider}/${response.message.model}`],
                [
                  "Provider",
                  response.provider === undefined
                    ? undefined
                    : `HTTP ${response.provider.status}${response.provider.requestId === undefined ? "" : ` · request ${response.provider.requestId}`}`,
                ],
                ["Stop", response.message.stopReason],
                ["Tokens", `${formatTokens(inputTokens(response.message.usage))} in · ${formatTokens(response.message.usage.output)} out`],
                ["TTFT", response.timing?.firstTokenAt === undefined ? undefined : formatDuration(response.timing.firstTokenAt - response.timing.startedAt)],
                ["Took", response.timing === undefined ? undefined : formatDuration(response.timing.endedAt - response.timing.startedAt)],
              ])
            : h.p.class("trj-desc").children(askedAgain ? "It was asked again in the next step." : "No answer was logged."),
        ],
      }),
      then
        ? Section(h, {
            title: then,
            aside: "AgentContinueHook",
            children: decision
              ? [
                  h.p.class("trj-desc").children(`It decided to ${decision.result === "continue" ? "go on" : "stop"}; by default, ${decision.why}.`),
                  Handlers(h, { handlers: decision.handlers, none: "No plugin weighed in." }),
                ]
              : null,
          })
        : null,
    );
  }

  /** What shaped a tool call's result: `ToolExecuteHook`'s handlers, the guards, the tool, and a cut. */
  function ToolPipeline(h: LiveH, props: { run: TrajectoryToolRun }): One {
    const credit = props.run.credit;
    const cut = credit?.cut;
    return h.div.class("trj-pipeline-steps").children(
      Section(h, {
        title: "Handlers",
        aside: "ToolExecuteHook",
        children: Handlers(h, { handlers: credit?.handlers, none: "No plugin changed the call or its result." }),
      }),
      Section(h, { title: "Guards", children: Checks(h, { checks: credit?.checks, none: "No guard checked it." }) }),
      Section(h, {
        title: "Tool",
        children: Facts(h, [
          ["Status", props.run.result === undefined ? "no result" : props.run.result.isError ? "error" : "ok"],
          ["Took", props.run.timing === undefined ? undefined : formatDuration(props.run.timing.endedAt - props.run.timing.startedAt)],
        ]),
      }),
      cut
        ? Section(h, {
            title: "Cut",
            children: h.p
              .class("trj-desc")
              .children(`The registry cut its text from ${cut.from.toLocaleString()} to ${cut.to.toLocaleString()} characters before the model read it.`),
          })
        : null,
    );
  }

  return { StepPipeline, ToolPipeline };
}
