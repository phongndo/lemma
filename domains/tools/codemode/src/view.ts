import type { ToolBodyProps, ToolView } from "@lemma/threads";
import { ToolViews } from "@lemma/threads";
import { Contained, view } from "@lemma/web";
import type { Content, LiveH, SlotsService } from "@lemma/web";
import { detailsOf, firstLine, liveCalls, scriptOutput } from "./calls.ts";
import type { CodemodeCallRecord, CodemodeDisplay } from "./details.ts";

const duration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);

/** The calls a script made, each with how it went, and how many more it made than are kept: placed among its caller's children. */
const Calls = (h: LiveH, props: { readonly calls: readonly CodemodeCallRecord[]; readonly omitted?: number | undefined }): Content[] =>
  props.calls.length === 0
    ? []
    : [
        h.ol.class("codemode-calls").children(
          props.calls.map((call) =>
            h.li.class(`codemode-call codemode-${call.status}`).children(
              h.span
                .class("codemode-mark")
                .attr("aria-label", call.status)
                .children(call.status === "ok" ? "✓" : call.status === "error" ? "✗" : "–"),
              h.span.class("codemode-name").children(call.name),
              call.args ? h.span.class("codemode-args tw:truncate").children(call.args) : null,
              h.span.class("codemode-time").children(call.replayed ? "from before the restart" : duration(call.durationMs)),
            ),
          ),
        ),
        props.omitted ? h.p.class("muted small").children(`…and ${props.omitted} more calls`) : null,
      ];

/** A call opened: the script, the calls it made (live while it runs), and what it printed. */
const CodemodeBody = view<ToolBodyProps>("CodemodeBody", (h, props) => {
  const details = detailsOf(props.result?.details);
  const calls = props.result === undefined ? liveCalls(props.output) : (details.calls ?? []);
  const text = scriptOutput(props.result?.content ?? []);
  const images = (props.result?.content ?? []).filter((part) => part.type === "image");
  return h.div
    .class("tool-body codemode-body")
    .children(
      typeof props.args?.code === "string" ? h.pre.class("codemode-code").children(props.args.code) : null,
      ...Calls(h, { calls, omitted: details.callsOmitted }),
      text.trim() !== "" ? h.div.class("output", props.result?.isError === true && "error").children(h.pre(text)) : null,
      images.length > 0
        ? h.div
            .class("images")
            .children(images.map((image) => (image.type === "image" ? h.img.attrs({ src: `data:${image.mimeType};base64,${image.data}`, alt: "" }) : null)))
        : null,
      details.usage ? h.p.class("muted small").children(`Models used: $${details.usage.cost.total.toFixed(4)}`) : null,
    );
});

/**
 * How the chat shows a `codemode` call: the script's first line on its line; opened, the script, its calls, and its
 * output; and outside the fold, what the `display` tools it called show (a page drawn), each as that tool's own view
 * draws it.
 */
export const codemodeView = (slots: SlotsService): ToolView => {
  const CodemodeDisplays = view<ToolBodyProps>("CodemodeDisplays", (h, props) => {
    /** Each display as the call its tool's view draws, and runs of one tool's its view draws together (`displays`). */
    const shown = (detailsOf(props.result?.details).displays ?? []).map((display: CodemodeDisplay, index): ToolBodyProps => ({
      id: `${props.id}/${index}`,
      name: display.name,
      args: display.title === undefined ? undefined : { title: display.title },
      result: {
        eventId: props.result!.eventId,
        content: display.content,
        isError: false,
        ...(display.details === undefined ? {} : { details: display.details }),
      },
      state: "ok",
    }));
    const runs: ToolBodyProps[][] = [];
    for (const call of shown) {
      const last = runs.at(-1);
      if (last !== undefined && last[0]!.name === call.name && slots.get(ToolViews, call.name)?.displays !== undefined) last.push(call);
      else runs.push([call]);
    }
    const drawn = runs.flatMap((run) => {
      const item = slots.get(ToolViews, run[0]!.name);
      if (item === undefined) return [];
      if (run.length > 1 && item.displays !== undefined) return [Contained(h, { slot: ToolViews, item, component: item.displays, props: { calls: run } })];
      return item.display === undefined ? [] : [Contained(h, { slot: ToolViews, item, component: item.display, props: run[0]! })];
    });
    // Nothing takes no room, and one run, the usual case, is drawn as itself; several are drawn side by side.
    return drawn.length === 0 ? null : drawn.length === 1 ? drawn[0]! : drawn;
  });
  return {
    icon: "code",
    summary: (args) => {
      const line = firstLine(args?.code);
      return line === undefined ? {} : { primary: line };
    },
    streaming: "code",
    action: ["ran", "script", "scripts"],
    body: CodemodeBody,
    display: CodemodeDisplays,
  };
};
