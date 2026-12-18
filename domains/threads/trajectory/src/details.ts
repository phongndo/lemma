import { formatDuration, formatTokens } from "@lemma/client/format";
import { contentText } from "@lemma/llm";
import type { AssistantMessage } from "@lemma/llm";
import { RECORD_KIND_LABEL, promptDiff, rebuildRequest, recordRequest } from "@lemma/sessions";
import type { AssistantRecord, LedgerRecord, SystemRecord, Timing, TrajectoryRequest } from "@lemma/sessions";
import { inputTokens } from "./scale.ts";
import { clockTime, plural } from "@lemma/web/format";
import { radioGroupKey } from "@lemma/web/keys";
import { ToolViews, formatThroughput, throughput } from "@lemma/threads";
import { CopyIcon, Markdown, XIcon } from "@lemma/look";
import { Contained, get, latest, local, ref, view } from "@lemma/web";
import type { Content, LiveH } from "@lemma/web";
import { createPipeline } from "./pipeline.ts";
import type { View, Kind, One, Selection } from "./state.ts";

/** A fact's value; one that is undefined or empty leaves its fact out. */
type Fact = readonly [string, One | undefined];

let tabLists = 0;

/** The selected record's or request's details, in tabs. */
export function createDetails(shared: View) {
  const { selection, tab, setTab, select, json, thinkingOf, callsOf, copy, deps, refs } = shared;

  /** Copies the request exactly as it was sent, rebuilt from the log. */
  const copyRequest = deps.plugin.action("copy the request", async (eventId: string) => {
    const rebuilt = rebuildRequest(deps.threads.branch(), eventId);
    if (rebuilt !== undefined) await copy(json(rebuilt));
  });
  const copyPre = deps.plugin.action("copy", (text: string) => copy(text));

  /** A titled part of a tab; `code` when its title is a name (a section's id, a tool's), set in code as names are. */
  function Section(h: LiveH, props: { title: string; code?: boolean; children: Content; aside?: Content }): One {
    return h.section
      .class("dt-section")
      .children(
        h.h4(h.span.class(props.code === true && "dt-code").children(props.title), props.aside ? h.span.class("dt-section-aside").children(props.aside) : null),
        props.children,
      );
  }

  function Facts(h: LiveH, rows: readonly Fact[]): One {
    return h.dl.class("dt-facts").children(rows.filter(([, value]) => value !== undefined && value !== "").flatMap(([key, value]) => [h.dt(key), h.dd(value)]));
  }

  function CopyRequest(h: LiveH, eventId: string): One {
    return h.button
      .class("icon-button")
      .attrs({ "aria-label": "Copy exact request", "data-tip": "Copy exact request" })
      .on("click", () => (copyRequest(eventId), undefined))
      .children(CopyIcon(h));
  }

  function Pre(h: LiveH, props: { text: string; error?: boolean }): One {
    return h.div.class("trj-pre-wrap").children(
      h.button
        .class("trj-copy")
        .attrs({ "aria-label": "Copy", "data-tip": "Copy" })
        .on("click", () => (copyPre(props.text), undefined))
        .children(CopyIcon(h)),
      h.pre.class("trj-pre", props.error === true && "trj-error").children(props.text),
    );
  }

  /** A part's source and size: the source's span, then the size, with no space between, as the stylesheet spaces them. */
  function Meta(h: LiveH, props: { source: string; chars: number; changed: boolean }): readonly One[] {
    return [
      h.span.class("trj-source").children(props.source),
      `${props.chars.toLocaleString()} chars`,
      props.changed ? h.span.class("trj-changed").children("changed") : null,
    ];
  }

  function SystemPrompt(h: LiveH, request: TrajectoryRequest): readonly One[] {
    const unsplit = request.sections.length > 0 && request.sections.every((section) => section.text === undefined);
    return [
      ...request.sections.map((section) =>
        Section(h, {
          title: section.id,
          code: true,
          aside: Meta(h, { source: section.source, chars: section.chars, changed: section.changed }),
          children: section.text !== undefined ? Pre(h, { text: section.text }) : null,
        }),
      ),
      unsplit && request.system ? Section(h, { title: "Whole prompt", children: Pre(h, { text: request.system }) }) : null,
    ];
  }

  function ToolsList(h: LiveH, request: TrajectoryRequest): readonly One[] {
    return request.tools.map((tool) =>
      Section(h, {
        title: tool.name,
        code: true,
        aside: Meta(h, { source: tool.source, chars: tool.chars, changed: tool.changed }),
        children: tool.spec ? [h.p.class("trj-desc").children(tool.spec.description), Pre(h, { text: json(tool.spec.parameters) })] : null,
      }),
    );
  }

  /** How a request's system prompt differs from the request before it (`lemma sessions inspect --request N --diff`). */
  function Diff(h: LiveH, previous: TrajectoryRequest | undefined, request: TrajectoryRequest): One | readonly One[] {
    if (previous === undefined) return h.p.class("trj-desc").children("This is the first request; everything in it is new (see System Prompt).");
    const sections = promptDiff(previous, request);
    if (sections.length === 0) return h.p.class("trj-desc").children("The system prompt is unchanged from the request before.");
    return sections.map((section) =>
      Section(h, {
        title: section.id,
        code: true,
        aside: [h.span.class("trj-source").children(section.source), section.status],
        children: h.pre
          .class("trj-pre", "trj-diff")
          .children(
            section.lines.map((line) =>
              h.span.class(`trj-diff-${line.kind}`).children(`${line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "}${line.text}\n`),
            ),
          ),
      }),
    );
  }

  /** Where a request's prompt came from, by contributing plugin. */
  function Sources(h: LiveH, request: TrajectoryRequest): One {
    const bySource = new Map<string, { chars: number; parts: string[] }>();
    const parts = [
      ...request.sections.map((section) => ({ source: section.source, chars: section.chars, label: section.id })),
      ...request.tools.map((tool) => ({ source: tool.source, chars: tool.chars, label: tool.name })),
    ];
    for (const part of parts) {
      const entry = bySource.get(part.source) ?? { chars: 0, parts: [] };
      entry.chars += part.chars;
      entry.parts.push(part.label);
      bySource.set(part.source, entry);
    }
    const rows = [...bySource].sort((a, b) => b[1].chars - a[1].chars);
    const max = Math.max(1, ...rows.map(([, entry]) => entry.chars));
    return h.div
      .class("trj-sources")
      .children(
        rows.map(([source, entry]) =>
          h.div
            .class("trj-source-row")
            .children(
              h.span.class("trj-source-name").children(source),
              h.span.class("trj-source-bar").children(h.i.style({ width: `${(entry.chars / max) * 100}%` })),
              h.span.class("trj-source-chars").children(entry.chars.toLocaleString()),
              h.span.class("trj-source-parts", "tw:truncate").children(entry.parts.join(", ")),
            ),
        ),
      );
  }

  interface Tab {
    readonly id: string;
    readonly label: string;
    /** Draws the tab's panel with the details' `h`. */
    readonly render: (h: LiveH) => Content;
  }

  const { StepPipeline, ToolPipeline } = createPipeline({ Section, Facts });

  function TimingFacts(h: LiveH, timing: Timing, message?: AssistantMessage): One {
    const decoding = timing.firstTokenAt === undefined ? undefined : timing.endedAt - timing.firstTokenAt;
    const rate = message === undefined ? undefined : throughput([{ message, timing }]);
    return Facts(h, [
      ["Started", clockTime(timing.startedAt)],
      [
        "First token",
        timing.firstTokenAt === undefined ? undefined : `${clockTime(timing.firstTokenAt)} · TTFT ${formatDuration(timing.firstTokenAt - timing.startedAt)}`,
      ],
      ["Ended", clockTime(timing.endedAt)],
      ["Duration", formatDuration(timing.endedAt - timing.startedAt)],
      ["Decoding", decoding === undefined ? undefined : formatDuration(decoding)],
      ["Throughput", rate === undefined ? undefined : formatThroughput(rate)],
    ]);
  }

  function requestTabs(request: TrajectoryRequest, assistant: AssistantRecord | undefined, previous: TrajectoryRequest | undefined): Tab[] {
    const usage = assistant?.message.usage;
    const timing = assistant?.timing;
    return [
      {
        id: "summary",
        label: "Summary",
        render: (h) => [
          Facts(h, [
            ["Model", request.model],
            ["Thinking", request.thinking],
            ["History", plural(request.messages, "message")],
            ["Composition", h.span.class("trj-mono").attr("data-tip", request.composition).children(request.composition.slice(0, 16))],
            ["Event", h.span.class("trj-mono").children(request.eventId)],
          ]),
          Section(h, {
            title: "Prompt by source",
            aside: `${request.sections.length} sections · ${request.tools.length} tools`,
            children: Sources(h, request),
          }),
          CopyRequest(h, request.eventId),
        ],
      },
      ...(assistant === undefined ? [] : [{ id: "pipeline", label: "Pipeline", render: (h: LiveH) => StepPipeline(h, { step: assistant.step }) }]),
      { id: "system", label: "System Prompt", render: (h) => SystemPrompt(h, request) },
      { id: "tools", label: "Tools", render: (h) => ToolsList(h, request) },
      { id: "diff", label: "Diff", render: (h) => Diff(h, previous, request) },
      ...(usage === undefined
        ? []
        : [
            {
              id: "usage",
              label: "Usage",
              render: (h: LiveH) =>
                Facts(h, [
                  ["Input", `${inputTokens(usage).toLocaleString()} tokens`],
                  ["Cache read", usage.cacheRead.toLocaleString()],
                  ["Cache write", usage.cacheWrite.toLocaleString()],
                  ["Uncached", usage.input.toLocaleString()],
                  ["Output", usage.output.toLocaleString()],
                  ["Reasoning", usage.reasoning?.toLocaleString()],
                  ["Cost", usage.cost.total > 0 ? `$${usage.cost.total.toFixed(4)}` : undefined],
                ]),
            },
          ]),
      ...(timing === undefined ? [] : [{ id: "timing", label: "Timing", render: (h: LiveH) => TimingFacts(h, timing, assistant?.message) }]),
    ];
  }

  function recordTabs(record: LedgerRecord, previous: TrajectoryRequest | undefined): Tab[] {
    switch (record.kind) {
      case "system":
        return [
          { id: "system", label: "System Prompt", render: (h) => SystemPrompt(h, record.request) },
          { id: "diff", label: "Diff", render: (h) => Diff(h, previous, record.request) },
          { id: "tools", label: "Tools", render: (h) => ToolsList(h, record.request) },
          { id: "sources", label: "Sources", render: (h) => Sources(h, record.request) },
        ];
      case "user":
        return [
          {
            id: "summary",
            label: "Summary",
            render: (h) => [
              Facts(h, [
                ["Turn", String(record.turn.index)],
                ["Sent", clockTime(record.at)],
              ]),
              Pre(h, { text: contentText(record.message.content) }),
            ],
          },
          { id: "raw", label: "Raw", render: (h) => Pre(h, { text: json(record.message) }) },
        ];
      case "assistant": {
        const message = record.message;
        const thinking = thinkingOf(record);
        const text = contentText(message.content);
        const request = record.step.request;
        return [
          {
            id: "summary",
            label: "Summary",
            render: (h) => [
              Facts(h, [
                ["Request", `#${record.requestNumber}`],
                ["Model", `${message.provider}/${message.model}`],
                ["Stop", message.stopReason],
                ["Error", message.errorMessage],
                ["Tokens", `${formatTokens(inputTokens(message.usage))} in · ${formatTokens(message.usage.output)} out`],
                ["Duration", record.timing === undefined ? undefined : formatDuration(record.timing.endedAt - record.timing.startedAt)],
                ["TTFT", record.timing?.firstTokenAt === undefined ? undefined : formatDuration(record.timing.firstTokenAt - record.timing.startedAt)],
                ["Tool calls", callsOf(record).join(", ")],
              ]),
              request
                ? h.button
                    .class("trj-link")
                    .on("click", () => (select({ type: "request", eventId: request.eventId }), undefined))
                    .children(`Open request #${record.requestNumber} →`)
                : null,
            ],
          },
          { id: "pipeline", label: "Pipeline", render: (h) => StepPipeline(h, { step: record.step }) },
          {
            id: "preview",
            label: "Preview",
            render: (h) => [
              thinking ? h.details.class("trj-thinking").children(h.summary("Thinking"), h.div.class("trj-quote").children(thinking)) : null,
              text ? h.div.class("trj-md").children(Markdown(h, { text })) : h.p.class("trj-desc").children("No text output."),
            ],
          },
          { id: "raw", label: "Raw", render: (h) => Pre(h, { text: json(message) }) },
          ...(record.timing === undefined ? [] : [{ id: "timing", label: "Timing", render: (h: LiveH) => TimingFacts(h, record.timing!, message) }]),
        ];
      }
      case "tool": {
        const run = record.run;
        const result = run.result === undefined ? undefined : contentText(run.result.content);
        const timing = run.timing;
        return [
          {
            id: "summary",
            label: "Summary",
            render: (h) => [
              Facts(h, [
                ["Tool", run.call.name],
                ["Status", run.result === undefined ? "no result" : run.result.isError ? "error" : "ok"],
                ["Duration", timing === undefined ? undefined : formatDuration(timing.endedAt - timing.startedAt)],
                ["Call id", h.span.class("trj-mono").children(run.call.id)],
              ]),
              Section(h, { title: "Payload", children: Pre(h, { text: json(run.call.arguments) }) }),
              result !== undefined ? Section(h, { title: "Result", children: Pre(h, { text: result, error: run.result?.isError === true }) }) : null,
            ],
          },
          { id: "pipeline", label: "Pipeline", render: (h) => ToolPipeline(h, { run }) },
          { id: "payload", label: "Payload", render: (h) => Pre(h, { text: json(run.call.arguments) }) },
          ...(result === undefined
            ? []
            : [{ id: "result", label: "Result", render: (h: LiveH) => Pre(h, { text: result, error: run.result?.isError === true }) }]),
          ...(record.spec === undefined
            ? []
            : [
                {
                  id: "schema",
                  label: "Schema",
                  render: (h: LiveH) => [h.p.class("trj-desc").children(record.spec!.description), Pre(h, { text: json(record.spec!.parameters) })],
                },
              ]),
          ...(timing === undefined
            ? []
            : [
                {
                  id: "timing",
                  label: "Timing",
                  render: (h: LiveH) =>
                    Facts(h, [
                      ["Started", clockTime(timing.startedAt)],
                      ["Ended", clockTime(timing.endedAt)],
                      ["Duration", formatDuration(timing.endedAt - timing.startedAt)],
                    ]),
                },
              ]),
        ];
      }
    }
  }

  /** A tool's own view (its `ToolViews` body), as a tab. */
  function viewTabs(record: LedgerRecord): Tab[] {
    const item = record.kind === "tool" ? deps.slots.get(ToolViews, record.run.call.name) : undefined;
    const body = item?.body;
    if (body === undefined || record.kind !== "tool") return [];
    return [
      {
        id: "view",
        label: "View",
        render: (h) => {
          const run = record.run;
          const result = run.result;
          return Contained(h, {
            slot: ToolViews,
            item: item!,
            component: body,
            props: {
              id: run.call.id,
              name: run.call.name,
              args: run.call.arguments,
              result:
                result === undefined
                  ? undefined
                  : { eventId: run.eventId ?? record.id, content: result.content, isError: result.isError, details: run.details },
              state: result === undefined ? "interrupted" : result.isError ? "error" : "ok",
            },
          });
        },
      },
    ];
  }

  /** What the selection shows: its kind, name, and place for the title, and its tabs. */
  interface Shown {
    readonly kind: Kind | "request";
    readonly name: string;
    readonly where: string;
    readonly tabs: readonly Tab[];
  }

  const shownFor = (s: Selection, records: readonly LedgerRecord[]): Shown | undefined => {
    const systemFor = (eventId: string | undefined) =>
      eventId === undefined ? undefined : records.find((record): record is SystemRecord => record.kind === "system" && record.request.eventId === eventId);
    // Requests in log order, for each one's predecessor (the Diff tab).
    const seen = new Map<string, TrajectoryRequest>();
    for (const record of records) {
      const request = recordRequest(record);
      if (request !== undefined && !seen.has(request.eventId)) seen.set(request.eventId, request);
    }
    const requests = [...seen.values()];
    const previousOf = (eventId: string | undefined) => {
      const index = requests.findIndex((request) => request.eventId === eventId);
      return index > 0 ? requests[index - 1] : undefined;
    };
    if (s.type === "record") {
      const record = records.find((candidate) => candidate.id === s.id);
      if (record === undefined) return undefined;
      const where =
        record.kind === "user"
          ? `Turn ${record.turn.index}`
          : record.kind === "system"
            ? `Request #${record.requestNumber}`
            : `Turn ${record.turn.index} · Step ${record.step.index}`;
      return {
        kind: record.kind,
        name: record.kind === "tool" ? record.run.call.name : "",
        where,
        tabs: [...recordTabs(record, previousOf(recordRequest(record)?.eventId)), ...viewTabs(record)],
      };
    }
    const assistant = records.find(
      (record): record is AssistantRecord => record.kind === "assistant" && !record.failed && record.step.request?.eventId === s.eventId,
    );
    const request = assistant?.step.request ?? systemFor(s.eventId)?.request;
    if (request === undefined) return undefined;
    return {
      kind: "request",
      name: assistant === undefined ? "" : `#${assistant.requestNumber}`,
      where: assistant === undefined ? "" : `Turn ${assistant.turn.index} · Step ${assistant.step.index}`,
      tabs: requestTabs(request, assistant, previousOf(s.eventId)),
    };
  };

  /**
   * The details, in tabs. The tab list keeps one Tab stop, the shown tab's; ← and → (Home, End) move between the tabs,
   * as a tab list's do, and ↑ and ↓ are left to the view, which moves the selection. A new selection draws its tabs
   * anew, so the one shown takes the focus when the view asks (`refs.focusTab`).
   */
  const Details = view<{ readonly records: readonly LedgerRecord[] }>("TrajectoryDetails", (h, props, model) => {
    const id = local(model, "id", () => `trj-tabs-${++tabLists}`);
    const s = selection();
    const shown = s === undefined ? undefined : shownFor(s, props.records);
    const tabs = latest(model, "tabs", shown?.tabs ?? []);
    if (shown === undefined) return null;
    const active = shown.tabs.find((candidate) => candidate.id === tab()) ?? shown.tabs[0];
    const activeIndex = Math.max(
      0,
      shown.tabs.findIndex((candidate) => candidate.id === active?.id),
    );
    const selectionKey = s!.type === "record" ? `record:${s!.id}` : `request:${s!.eventId}`;
    const base = get(id);
    return h.aside
      .class("trj-details", "dt-details")
      .attr("aria-label", "Event details")
      .children(
        h.div
          .class("dt-tabs")
          .attrs({ role: "tablist", "aria-label": "Event details" })
          .onMount(
            ref<HTMLDivElement>((list) => {
              // Heard on the list itself, so its `currentTarget` is the list.
              const keydown = (event: KeyboardEvent) => {
                // ← → Home End, from the tab focused (not the close button beside them); ↑ and ↓ move the selection.
                if (event.key === "ArrowUp" || event.key === "ArrowDown") return;
                const next = tabs()[radioGroupKey(event as KeyboardEvent & { readonly currentTarget: Element }, undefined, "tab") ?? -1];
                if (next === undefined) return;
                event.stopPropagation();
                setTab(next.id);
              };
              list.addEventListener("keydown", keydown);
              return () => list.removeEventListener("keydown", keydown);
            }),
          )
          .children(
            h.button
              .class("dt-close")
              .attrs({ "aria-label": "Close details", "data-tip": "Close (Esc)" })
              .on("click", () => (select(undefined), undefined))
              .children(XIcon(h)),
            shown.tabs.map((candidate, index) => {
              const selected = active?.id === candidate.id;
              return h.button
                .key(`${selectionKey}:${candidate.id}`)
                .class("dt-tab")
                .attrs({
                  role: "tab",
                  id: `${base}-${index}`,
                  "data-tab": candidate.id,
                  "aria-selected": String(selected),
                  "aria-controls": `${base}-panel`,
                  tabindex: selected ? "0" : "-1",
                })
                .on("click", () => (setTab(candidate.id), undefined))
                .onMount(
                  ref<HTMLButtonElement>((button) => {
                    if (!selected || refs.focusTab !== true) return;
                    refs.focusTab = false;
                    button.focus({ preventScroll: true });
                  }),
                )
                .children(candidate.label);
            }),
          ),
        h.div
          .class("dt-details-title")
          .children(
            h.span.class("trj-dot").attr("data-kind", shown.kind),
            h.span.class("trj-details-kind").children(shown.kind === "request" ? "request" : RECORD_KIND_LABEL[shown.kind]),
            shown.name ? h.span.class("trj-mono").children(shown.name) : null,
            h.span.class("trj-details-where", "tw:truncate").children(shown.where),
          ),
        h.div
          .class("trj-detail-body")
          .attrs({ role: "tabpanel", id: `${base}-panel`, "aria-labelledby": `${base}-${activeIndex}` })
          .children(active?.render(h)),
      );
  });

  return { Details };
}
