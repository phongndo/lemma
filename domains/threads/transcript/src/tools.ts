import { formatDuration } from "@lemma/client/format";
import { contentText } from "@lemma/llm";
import type { ImageContent, TextContent } from "@lemma/llm";
import { diffStats, parseDiff, readDetails } from "./details.ts";
import { partialStringField, summarizeArgs, truncateLines, ToolViews, ChatTool } from "@lemma/threads";
import { formatElapsed } from "./format.ts";
import type { ToolResultView, ChatToolProps, ThreadsService, ToolBodyProps } from "@lemma/threads";
import type { View } from "@effect/ui";
import type { ClientService, LiveH, SlotsService } from "@lemma/web";
import { ChevronDownIcon, ChevronIcon, FileTypeIcon, Icon, Spinner } from "@lemma/look";
import { Contained, get, local, ref, set, view } from "@lemma/web";
import type { Chat } from "./config.ts";

const imageSrc = (image: ImageContent) => `data:${image.mimeType};base64,${image.data}`;

/** One thing drawn among its parent's children: a node, a text, or nothing. A list of them is placed as several. */
export type Piece = View.Content<any, never> | string | false | null | undefined;

/** What a view draws when it shows nothing: a component draws one node, and an empty text takes no room. */
export const nothing = (h: LiveH): Piece => h.text("");

/** The images among `content`: a prompt's, or a tool result's. */
export function Images(h: LiveH, content: readonly (TextContent | ImageContent)[]): Piece {
  const images = content.filter((part): part is ImageContent => part.type === "image");
  return images.length === 0
    ? null
    : h.div.class("images").children(images.map((image) => h.img.attrs({ src: imageSrc(image), alt: "Attached image", loading: "lazy" })));
}

/** Lines of a tool's output shown before "more lines". */
const OUTPUT_LINES = 14;

/**
 * A call's output. `error` marks a failed call's (`.output.error`): a hook for a theme to style, as the default leaves
 * the output its colors and marks the failure on the body's edge (`.tool-error`).
 */
const Output = view<{ readonly text: string; readonly error?: boolean }>("ChatToolOutput", (h, props, model) => {
  const all = local(model, "all", false);
  const text = props.text.replace(/\n+$/, "");
  const cut = truncateLines(text, OUTPUT_LINES);
  return h.div.class("output", props.error === true && "error").children(
    h.pre(get(all) ? text : cut.text),
    cut.hidden > 0
      ? h.button
          .class("link-button output-more")
          .attr("aria-expanded", String(get(all)))
          .on("click", () => (set(all, (shown) => !shown), undefined))
          .children(ChevronDownIcon(h), get(all) ? "Fewer lines" : `${cut.hidden} more lines`)
      : null,
  );
});

const Diff = (h: LiveH, diff: string): Piece =>
  h.pre.class("diff").children(parseDiff(diff).map((line) => h.span.class(`diff-${line.kind}`).children(line.text, "\n")));

export type ToolState = "running" | "queued" | "ok" | "error" | "interrupted";

/** A logged call's state: its result's, or with none yet, running while its turn runs and interrupted once it has stopped. */
export const toolStateOf = (result: ToolResultView | undefined, running: boolean): ToolState =>
  result === undefined ? (running ? "running" : "interrupted") : result.stopped ? "interrupted" : result.isError ? "error" : "ok";

export interface ToolCardProps {
  readonly chat: Chat;
  readonly id: string;
  /** What a streamed call was shown as before its id arrived; see `Chat.seen`. */
  readonly before?: string | undefined;
  readonly name: string;
  readonly args: Record<string, unknown> | undefined;
  readonly partial?: string | undefined;
  readonly result?: ToolResultView | undefined;
  readonly state: ToolState;
}

/**
 * A tool call, through the `chat.tool` part, with the chat's open state, its live output, and how long it has run.
 * Only a running call reads the live output and the clock, so the others do not draw again as a turn streams.
 */
export const ToolCard = view<ToolCardProps>("ChatToolCard", (h, props) => {
  const { chat } = props;
  // Every call starts as one quiet line unless configured otherwise.
  const defaultOpen = chat.config.expandTools;
  const running = props.state === "running";
  /** The last lines a running tool printed, as many as its result will show; the result replaces them. */
  const output = () => {
    const text = chat.threads.live().output.get(props.id)?.replace(/\n+$/, "");
    return text === undefined || text === "" ? undefined : text.split("\n").slice(-OUTPUT_LINES).join("\n");
  };
  // Measured from when the call first appeared, streamed or logged: close enough to show that a slow command is still going.
  // Read again when the id changes: a streamed call can be shown before its id arrives.
  const shownAt = chat.seen(props.id, props.before);
  return ChatTool(h, {
    id: props.id,
    name: props.name,
    args: props.args,
    partial: props.partial,
    result: props.result,
    state: props.state,
    output: running ? output() : undefined,
    elapsed: running ? chat.now() - shownAt : undefined,
    open: chat.isOpen(props.id, defaultOpen),
    onToggle: () => chat.toggle(props.id, defaultOpen),
  });
});

/**
 * The default `chat.tool` part: one quiet line (status, name, summary,
 * diffstat, time) that opens to the tool's `ToolViews` body, else the chat's.
 */
export const toolView = (deps: { readonly client: ClientService; readonly threads: ThreadsService; readonly slots: SlotsService }) =>
  view<ChatToolProps>("ChatToolView", (h, props) => {
    const { client, threads, slots } = deps;
    const context = () => {
      const info = client.info();
      return info === undefined ? {} : { cwd: threads.active()?.cwd ?? info.cwd, home: info.home };
    };
    /** A plugin's view of this tool, when one fills the slot for it. */
    const custom = slots.get(ToolViews, props.name);
    const details = readDetails(props.result?.details);
    const summary = custom?.summary?.(props.args, context()) ?? summarizeArgs(props.args);
    const streaming = custom?.streaming;
    const primary = summary.primary ?? (props.partial === undefined || streaming === undefined ? undefined : partialStringField(props.partial, streaming));
    const outputText = props.result === undefined ? "" : contentText(props.result.content);
    const diff = details.diff;
    const stats = diff === undefined ? undefined : diffStats(parseDiff(diff));
    const open = props.open;
    const argsShown = summary.primary === undefined && props.args !== undefined && Object.keys(props.args).length > 0;
    const timing = props.result?.timing;
    const duration = timing === undefined ? undefined : timing.endedAt - timing.startedAt;
    /** A tool whose view gives an icon says what it did by it; any other is named. */
    const named = custom?.icon === undefined || primary === undefined;
    /** A command or a path, which reads as code. */
    const code = summary.shell === true || summary.file !== undefined;
    return h.div.class(`tool tool-${props.state}`, open && "open").children(
      h.button
        .class("row-head tool-head")
        .attr("aria-expanded", String(open))
        .on("click", () => (props.onToggle(), undefined))
        .children(
          h.span
            .class("row-icon tool-status")
            .children(props.state === "running" || props.state === "queued" ? Spinner(h) : Icon(h, { name: custom?.icon ?? "puzzle" })),
          h.span.class("row-label").children(
            // The icon is not read out: the tool's name still is.
            h.span.class("tool-name", !named && "sr-only").children(props.name || "tool"),
            summary.file ? FileTypeIcon(h, { path: summary.file.path, kind: summary.file.kind, class: "tool-file-icon" }) : null,
            primary ? h.span.class("tool-primary", code && "tool-code").children(primary) : null,
            summary.secondary ? h.span.class("tool-secondary").children(summary.secondary) : null,
          ),
          h.span
            .class("tool-meta")
            .children(
              stats
                ? h.span.class("diffstat").children(h.span.class("add").children(`+${stats.added}`), " ", h.span.class("del").children(`−${stats.removed}`))
                : null,
              details.exitCode !== undefined && details.exitCode !== 0 ? h.span.class("tool-fail").children(`exit ${details.exitCode}`) : null,
              props.state === "error" && details.exitCode === undefined ? h.span.class("tool-fail").children("failed") : null,
              props.state === "interrupted" ? h.span(props.result === undefined ? "no result" : "stopped") : null,
              duration !== undefined && duration >= 1000 ? h.span.class("tool-time").children(formatDuration(duration)) : null,
              props.elapsed !== undefined && props.elapsed >= 1000 ? h.span(formatElapsed(props.elapsed)) : null,
            ),
          ChevronIcon(h, { class: "chevron row-chevron" }),
        ),
      !open
        ? null
        : // A view with a summary and no body leaves the body to the chat's own.
          custom?.body !== undefined
          ? Contained(h, {
              slot: ToolViews,
              item: custom,
              component: custom.body,
              props: { id: props.id, name: props.name, args: props.args, result: props.result, state: props.state, output: props.output },
            })
          : DefaultBody(h, {
              args: props.args,
              result: props.result,
              state: props.state,
              argsShown,
              diff,
              outputText,
              liveOutput: props.output,
              details,
            }),
    );
  });

function DefaultBody(
  h: LiveH,
  props: {
    readonly args: Record<string, unknown> | undefined;
    readonly result?: ToolResultView | undefined;
    readonly state: ToolState;
    readonly argsShown: boolean;
    readonly diff: string | undefined;
    readonly outputText: string;
    /** What a running tool has printed so far. */
    readonly liveOutput: string | undefined;
    readonly details: ReturnType<typeof readDetails>;
  },
): Piece {
  const { diff, outputText, details } = props;
  return h.div
    .class("tool-body")
    .children(
      props.argsShown ? h.pre.class("tool-args").children(JSON.stringify(props.args, null, 2)) : null,
      diff ? Diff(h, diff) : null,
      props.result === undefined && props.liveOutput ? h.div.class("output").children(h.pre(props.liveOutput)) : null,
      outputText && !(diff !== undefined && props.state === "ok") ? Output(h, { props: { text: outputText, error: props.state === "error" } }) : null,
      props.result ? Images(h, props.result.content) : null,
      details.truncated
        ? h.p.class("muted small").children(`Output truncated${details.fullOutputPath ? ` — full output in ${details.fullOutputPath}` : ""}`)
        : null,
      props.state === "ok" && !outputText && diff === undefined && !props.result?.content.some((part) => part.type === "image")
        ? h.p.class("muted small").children("No output")
        : null,
    );
}

/**
 * A display's box, hidden while what it holds draws nothing: a tool's view may draw nothing for a call, and an empty
 * box would take its place in the turn. What a component drew is known only once it is in the page, so it is watched.
 */
const hiddenWhileEmpty = ref<HTMLElement>((box) => {
  const check = () => {
    // A view that draws nothing leaves an empty text. An element child says it drew something without reading every text
    // under it, which a page's display holds much of.
    const empty = box.firstElementChild === null && box.textContent === "";
    if (box.hidden !== empty) box.hidden = empty;
  };
  check();
  const observer = new MutationObserver(check);
  observer.observe(box, { childList: true, characterData: true, subtree: true });
  return () => observer.disconnect();
});

/** A run of one tool's calls its view draws as one (`displays`), where their displays go. */
export const ToolDisplays = view<{ readonly chat: Chat; readonly name: string; readonly calls: readonly ToolBodyProps[] }>("ChatToolDisplays", (h, props) => {
  const item = props.chat.toolView(props.name);
  if (item?.displays === undefined) return nothing(h);
  return h.div
    .class("tool-display")
    .onMount(hiddenWhileEmpty)
    .children(Contained(h, { slot: ToolViews, item, component: item.displays, props: { calls: props.calls } }));
});

/**
 * What a call shows the reader outside its line (its `ToolViews` item's `display`, a page it drew), once it has a
 * result, or while it runs for a view drawn `live`: under its line in a turn shown unfolded, after the fold holding it
 * otherwise. Nothing for a tool whose view has none, and a box kept hidden for a call it draws nothing for, so neither
 * takes a place in the turn.
 */
export const ToolDisplay = view<{ readonly chat: Chat } & Omit<ToolBodyProps, "output">>("ChatToolDisplay", (h, props) => {
  const item = props.chat.toolView(props.name);
  if (item?.display === undefined || (props.result === undefined && item.live !== true)) return nothing(h);
  return h.div
    .class("tool-display")
    .onMount(hiddenWhileEmpty)
    .children(
      Contained(h, {
        slot: ToolViews,
        item,
        component: item.display,
        props: { id: props.id, name: props.name, args: props.args, result: props.result, state: props.state },
      }),
    );
});
