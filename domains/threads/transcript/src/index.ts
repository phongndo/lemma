import { formatDuration, formatTokens } from "@lemma/client/format";
import { parseModelRef } from "@lemma/llm";
import type { TextContent } from "@lemma/llm";
import { formatElapsed, sentTime, summarizeUsage } from "./format.ts";
import {
  answerText,
  formatThroughput,
  throughput,
  foldRunning,
  foldTurn,
  draftEntries,
  parseDraftArgs,
  createProjector,
  pendingToolCalls,
  markKey,
  queuePlaces,
  ChatThinkingPart,
  ChatToolPart,
  ChatTurnFooterPart,
  ChatUserPart,
  ChatWorkingPart,
  ChatWorkGroupPart,
  ChatWorkPart,
  ErrorActions,
  PromptActions,
  Threads,
  Views,
  ChatThinking,
  ChatTurnFooter,
  ChatUser,
  ChatWork,
  ChatWorkGroup,
  ChatWorking,
  ToolViews,
  ContextViews,
} from "@lemma/threads";
import type {
  TurnEntry,
  DraftBlock,
  AssistantItem,
  AttemptItem,
  Block,
  Item,
  TurnView,
  ChatThinkingProps,
  ChatTurnFooterProps,
  ChatUserProps,
  ChatWorkGroupProps,
  ChatWorkingProps,
  ChatWorkProps,
  QueuePlaces,
  PromptActionProps,
  PromptInfo,
  ThreadsService,
} from "@lemma/threads";
import { errorView } from "./error.ts";
import { thoughtHeadline, thoughtTitles } from "./thought.ts";
import { displayedCalls, displayEntries, workEntries } from "./work.ts";
import type { DisplayEntry, WorkEntry } from "./work.ts";
import { pendingMark } from "./prompt-rail.ts";
import { createNow } from "@lemma/web/now";
import {
  Client,
  Contained,
  Each,
  Notify,
  Router,
  Slots,
  WebPlugins,
  defineWebPlugin,
  get,
  memo,
  peek,
  perform,
  provide,
  ref,
  run,
  set,
  ownState,
  untrack,
  view,
} from "@lemma/web";
import { Atom } from "effect/reactivity";
import { WithdrawSteer } from "./reads.ts";
import type { LiveH, Part, SlotComponent, SlotsService } from "@lemma/web";
import { AlertIcon, ChevronIcon, BrainIcon, Icon, Markdown, RedoIcon, CopyButton, XIcon, iconView } from "@lemma/look";
import { Actions } from "@lemma/actions";
import styles from "./chat.css?inline";
import { ChatConfig } from "./config.ts";
import type { Chat, StreamingStep } from "./config.ts";
import { ChatView, promptAnchor } from "./chat-view.ts";
import { addSettings } from "./settings.ts";
import { Images, ToolCard, ToolDisplay, ToolDisplays, nothing, toolStateOf, toolView } from "./tools.ts";
import { keptByThread } from "./kept.ts";
import type { TurnWindow } from "./windowing.ts";
import type { Piece } from "./tools.ts";

/*
 * The transcript is drawn as a tree of components, each keyed by what it shows (a turn's key, an item's id, a block's
 * key, a step's id), so that what changes draws again alone: a streaming step reads its draft (`Chat.draft`) and draws
 * with each delta, while the turn around it reads only which steps stream (`Chat.steps`). Pieces that draw several
 * nodes side by side (a call's line and its display, a message's blocks) are plain functions placed among their
 * caller's children, as the stylesheet's selectors (`.work-body > .md`, `.turn + .turn`) expect them there.
 */

/** No entries: one array, so a prop given it stays equal from one draw to the next. */
const NONE: readonly never[] = Object.freeze([]);
/** How many threads' choices of what is open, and calls' first-seen times, are kept: the latest visited. */
const CHOSEN_THREADS = 50;
/** How many calls' first-seen times a thread keeps: the latest drawn, the running ones among them. */
const SEEN_CALLS = 500;

/** A prompt's text as written: its text parts, a blank line between them. */
const textOf = (content: ChatUserProps["content"]): string =>
  content
    .filter((part): part is TextContent => part.type === "text")
    .map((part) => part.text)
    .join("\n\n");

/**
 * The default `chat.user` part: the prompt as sent, over a steer a quiet mark saying so, and under a placed one, while
 * the pointer is on it, when it was sent and its `PromptActions`.
 */
const UserView = view<ChatUserProps>("ChatUserView", (h, props) => {
  const text = textOf(props.content);
  return h.div
    .class("user-prompt")
    .children(
      props.steer ? h.div.class("steer-mark").attr("data-tip", "Steered the running turn").children(RedoIcon(h), "Steer") : null,
      h.div.class("user-message").children(text ? h.div.class("user-text").children(text) : null, Images(h, props.content)),
      props.prompt ? PromptFooter(h, props.prompt) : null,
    );
});

/** When a prompt was sent, its full date in the tooltip, then its `PromptActions`. */
function PromptFooter(h: LiveH, prompt: PromptInfo): Piece {
  // Read as the prompt draws: a label from before midnight stays "today"'s until the transcript draws it again.
  const time = sentTime(prompt.at, Date.now());
  return h.div.class("prompt-footer").children(
    // Focusable, so its tooltip, the full date, reaches a keyboard too.
    h.time
      .class("prompt-time")
      .attrs({ datetime: new Date(prompt.at).toISOString(), tabindex: "0", "data-tip": time.full })
      .children(time.label),
    h.div.class("prompt-actions").children(Each(h, { slot: PromptActions, props: { prompt } })),
  );
}

/** The transcript's own `PromptActions` item: copies the prompt's text. */
const CopyPrompt = view<PromptActionProps>("ChatCopyPrompt", (h, props) => {
  const text = textOf(props.prompt.content);
  return text ? CopyButton(h, { text, label: "Copy prompt" }) : nothing(h);
});

/** The transcript's own `PromptActions` item: copies the address of the thread opened at the prompt (`promptAnchor`). */
const copyLink = (threads: ThreadsService) =>
  view<PromptActionProps>("ChatCopyLink", (h, props) =>
    CopyButton(h, {
      text: new URL(`${threads.href(props.prompt.sessionId)}#${promptAnchor(props.prompt.eventId)}`, window.location.href).href,
      label: "Copy link to this prompt",
      icon: "link",
    }),
  );

/** A thought, through the `chat.thinking` part, opened and closed with the chat's other disclosures. */
const Thinking = view<{
  readonly chat: Chat;
  readonly id: string;
  readonly text: string;
  readonly redacted?: boolean | undefined;
  readonly live?: boolean | undefined;
}>("ChatThought", (h, props) =>
  ChatThinking(h, {
    text: props.text,
    redacted: props.redacted,
    live: props.live,
    open: props.chat.isOpen(props.id, false),
    onToggle: () => props.chat.toggle(props.id, false),
  }),
);

/**
 * The default `chat.thinking` part: one line, the thought's title (the latest while it is written), that opens to the
 * thought as markdown. A thought with no titles is named by its first line, which, once it is open, shows under it.
 */
const ThinkingView = view<ChatThinkingProps>("ChatThinkingView", (h, props) => {
  const open = props.open;
  // Its titles, read once per draw of a thought being written: the headline and whether it has any both come from them.
  const titles = thoughtTitles(props.text);
  const headline = thoughtHeadline(props.text, props.live === true, titles);
  const titled = titles.length > 0;
  const empty = props.text.trim() === "";
  const fallback = props.redacted ? "Reasoning hidden" : props.live ? "Thinking" : "Thought";
  const label = open && !empty && !titled ? fallback : headline || fallback;
  return h.div.class("thinking", open && "open", props.live === true && "live").children(
    h.button
      .class("row-head thinking-head")
      .attr("aria-expanded", String(open))
      .prop("disabled", empty)
      .on("click", () => (props.onToggle(), undefined))
      .children(
        h.span.class("row-icon").children(BrainIcon(h)),
        h.span.class("row-label thinking-preview").children(label),
        !empty ? ChevronIcon(h, { class: "chevron row-chevron" }) : null,
      ),
    open && !empty ? Markdown(h, { text: props.text, class: "thinking-body", streaming: props.live === true }) : null,
  );
});

/**
 * One block of a message, as the nodes it draws among its message's. `scope` names its step (the attempt's own id for
 * a failed attempt), so a thought opened while it streamed stays open once the message is logged. A tool call draws
 * its view's `display` under its line unless `displays` is false: inside a fold, which draws them after itself.
 */
function blockView(h: LiveH, chat: Chat, block: Block, scope: string, turnEnded: boolean, displays?: boolean): Piece[] {
  switch (block.kind) {
    case "text":
      return [Markdown(h, { text: block.text }, { key: `md:${block.key}` })];
    case "thinking":
      return block.text.trim() || block.redacted
        ? [Thinking(h, { key: `thought:${block.key}`, props: { chat, id: `${scope}:${block.index}`, text: block.text, redacted: block.redacted } })]
        : [];
    case "tool": {
      const toolState = toolStateOf(block.result, !turnEnded && chat.threads.busy());
      const call = { id: block.call.id, name: block.call.name, args: block.call.arguments, result: block.result, state: toolState };
      return [
        ToolCard(h, { key: `tool:${block.key}`, props: { chat, ...call } }),
        displays !== false ? ToolDisplay(h, { key: `display:${block.key}`, props: { chat, ...call } }) : null,
      ];
    }
  }
}

/** A message's blocks; see `blockView`. */
const blocksView = (h: LiveH, chat: Chat, blocks: readonly Block[], scope: string, turnEnded: boolean, displays?: boolean): Piece[] =>
  blocks.flatMap((block) => blockView(h, chat, block, scope, turnEnded, displays));

/** A line of an error, what it quotes in backticks (a command to run) shown as code. */
function ErrorLine(h: LiveH, text: string, className?: string): Piece {
  // Split on a capture: the odd parts are what was quoted.
  const parts = text.split(/`([^`]+)`/).map((part, index) => (index % 2 === 1 ? h.code(part) : part));
  return className === undefined ? h.p(...parts) : h.p.class(className).children(...parts);
}

/**
 * An error in the transcript, read for a person (see `errorView`), with a button that copies what it shows, and what
 * plugins offer to fix it (`ErrorActions`), for a failed model request.
 */
function ErrorNote(h: LiveH, message: string, request?: { readonly provider: string; readonly model: string }): Piece {
  const shown = errorView(message);
  return h.div
    .class("callout callout-error chat-error")
    .children(
      AlertIcon(h),
      h.div
        .class("chat-error-text")
        .children(
          ErrorLine(h, shown.summary, "chat-error-summary"),
          shown.description ? ErrorLine(h, shown.description) : null,
          shown.hint ? ErrorLine(h, shown.hint) : null,
          request
            ? h.div.class("chat-error-actions").children(Each(h, { slot: ErrorActions, props: { provider: request.provider, model: request.model, message } }))
            : null,
        ),
      CopyButton(h, { text: [shown.summary, shown.description, shown.hint].filter((line) => line !== undefined).join("\n"), label: "Copy error" }),
    );
}

/** Why a message ended, when it is worth saying: a stop the person asked for is not. */
function StopNote(h: LiveH, item: AssistantItem): Piece {
  if (item.message.stopReason === "error")
    return ErrorNote(h, item.message.errorMessage ?? "The model request failed.", { provider: item.message.provider, model: item.message.model });
  if (item.message.stopReason === "length") return h.p.class("note").children("Output hit the model's token limit");
  return null;
}

/** A model call that failed, as a row that opens to what it wrote. */
const FailedAttempt = view<{ readonly chat: Chat; readonly item: AttemptItem }>("ChatFailedAttempt", (h, props) => {
  const { chat, item } = props;
  const open = chat.isOpen(item.id, false);
  const hasContent = item.blocks.some((block) => block.kind !== "text" || block.text.trim() !== "");
  return h.div.class("attempt", open && "open").children(
    h.button
      .class("row-head attempt-head")
      .attr("aria-expanded", String(open))
      .prop("disabled", !hasContent)
      .on("click", () => (chat.toggle(item.id, false), undefined))
      .children(
        h.span.class("row-icon").children(AlertIcon(h)),
        h.span.class("attempt-label").children("Attempt failed"),
        h.span.class("attempt-error tw:truncate").children(item.message.errorMessage ?? ""),
        h.span.class("attempt-time").children(formatDuration(item.timing.endedAt - item.timing.startedAt)),
      ),
    open && hasContent ? h.div.class("attempt-body").children(blocksView(h, chat, item.blocks, item.id, true, false)) : null,
  );
});

/** Context a plugin added to the conversation, as a line: its plugin and its first line, the whole text in the tooltip. */
const ContextLine = (h: LiveH, source: string, text: string): Piece =>
  h.div
    .class("divider")
    .attr("data-tip", text)
    .children(h.span(`Context from ${source}: ${text.split("\n")[0]}`));

/** A prompt: its element names its event (`data-prompt`), for its link (`promptAnchor`) to find. */
const PromptItem = view<{ readonly chat: Chat; readonly item: Extract<Item, { kind: "user" }>; readonly mark?: string | undefined }>(
  "ChatPrompt",
  (h, props) => {
    const sessionId = props.chat.threads.activeId();
    const { id, at, content, steer } = props.item;
    const prompt: PromptInfo | undefined = sessionId === undefined ? undefined : { sessionId, eventId: id, at, content, steer: steer === true };
    return h.div
      .class("prompt")
      .attrs({ "data-prompt": id, "data-mark": props.mark })
      .children(ChatUser(h, { content, steer: props.item.steer, prompt }));
  },
);

/** A model's message: its blocks, and why it ended when that is worth saying (`note`). */
const AssistantMessage = view<{
  readonly chat: Chat;
  readonly item: AssistantItem;
  readonly turnEnded: boolean;
  readonly note: boolean;
  readonly displays?: boolean | undefined;
}>("ChatMessage", (h, props) => {
  const { chat, item } = props;
  return h.div
    .class("assistant")
    .children(...blocksView(h, chat, item.blocks, item.stepId ?? item.id, props.turnEnded, props.displays), props.note ? StopNote(h, item) : null);
});

/**
 * An item, as the nodes it draws among its turn's. `mark`: a steer's place on the prompt rail (`PromptMark.key`),
 * which it marks. `displays`: as `blockView`'s. A model call the person stopped shows what it had written, as it was,
 * and nothing when it had not begun.
 */
function itemView(
  h: LiveH,
  chat: Chat,
  item: Item,
  options: { readonly turnEnded: boolean; readonly note?: boolean; readonly mark?: string | undefined; readonly displays?: boolean },
): Piece[] {
  const key = `item:${item.id}`;
  switch (item.kind) {
    case "user":
      return [PromptItem(h, { key, props: { chat, item, mark: options.mark } })];
    case "assistant":
      return [AssistantMessage(h, { key, props: { chat, item, turnEnded: options.turnEnded, note: options.note !== false, displays: options.displays } })];
    case "attempt":
      return item.message.stopReason === "aborted" ? blocksView(h, chat, item.blocks, item.id, true) : [FailedAttempt(h, { key, props: { chat, item } })];
    case "compaction":
      return [
        h.div
          .key(key)
          .class("divider")
          .attr("data-tip", item.summary)
          .children(h.span(`Context compacted · ${formatTokens(item.tokensBefore)} tokens summarized`)),
      ];
    case "context": {
      const found = chat.contextView(item.source);
      if (found === undefined) return [ContextLine(h, item.source, item.text)];
      return [
        Contained(h, {
          slot: ContextViews,
          item: found,
          component: found.component,
          key,
          props: { id: item.id, source: item.source, content: item.content, display: item.display, requestId: item.requestId, at: item.at },
        }),
      ];
    }
    case "orphan-result":
      return [
        ToolCard(h, {
          key,
          props: {
            chat,
            id: item.id,
            name: item.message.toolName,
            args: undefined,
            result: { eventId: item.id, content: item.message.content, isError: item.message.isError },
            state: item.message.isError ? "error" : "ok",
          },
        }),
      ];
  }
}

/** The default `chat.turn-footer` part. */
const TurnFooter = view<ChatTurnFooterProps>("ChatTurnFooterView", (h, props) => {
  const usage = summarizeUsage(props.turn.usage);
  const rate = throughput(props.turn.items.flatMap((item) => (item.kind === "assistant" ? [item] : [])));
  const speed = rate === undefined ? undefined : formatThroughput(rate);
  const title = speed === undefined ? usage.title : `${usage.title}\nSpeed ${speed} while streaming`;
  const duration = props.turn.endedAt === undefined ? undefined : props.turn.endedAt - props.turn.startedAt;
  const model = props.turn.models.map((ref) => parseModelRef(ref)?.model ?? ref).join(", ");
  const reason = props.turn.end?.reason;
  return h.footer.class("turn-footer").children(
    props.answer ? CopyButton(h, { text: props.answer, label: "Copy response", class: "turn-copy" }) : null,
    // A turn the person stopped has no badge: its section ends with a line saying so.
    reason === "max-steps" ? h.span.class("badge badge-warn").children("step limit") : null,
    reason === "error" ? h.span.class("badge badge-error").children("error") : null,
    // Focusable, so the tokens in its tooltip reach a keyboard too; read out whole, and shown where nothing hovers.
    h.span
      .class("turn-usage")
      .attrs({ tabindex: "0", "data-tip": title })
      .children(
        model ? h.span(model) : null,
        props.turn.usage.totalTokens > 0 ? h.span.class("turn-tokens").attr("aria-hidden", "true").children(`↑${usage.input} ↓${usage.output}`) : null,
        speed ? h.span.attr("aria-hidden", "true").children(speed) : null,
        usage.cost ? h.span(usage.cost) : null,
        duration !== undefined ? h.span(formatDuration(duration)) : null,
        h.span.class("sr-only").children(title),
      ),
  );
});

/** Calls made one after another in folded work, under their `chat.work-group` line, opened and closed by the reader. */
const WorkGroup = view<{ readonly chat: Chat; readonly group: Extract<WorkEntry, { kind: "group" }>; readonly turnEnded: boolean }>(
  "ChatWorkGroup",
  (h, props) => {
    const { chat, group } = props;
    return ChatWorkGroup(h, {
      summary: group.summary,
      tools: group.tools,
      failed: group.failed,
      at: group.at,
      open: chat.isOpen(group.key, chat.config.expandTools),
      onToggle: () => chat.toggle(group.key, chat.config.expandTools),
      children: group.rows.flatMap((row) => workEntryView(h, chat, row, props.turnEnded)),
    });
  },
);

/** An entry of folded work: a block on its own, an item whole, or calls made one after another under their line. */
function workEntryView(h: LiveH, chat: Chat, entry: WorkEntry, turnEnded: boolean): Piece[] {
  switch (entry.kind) {
    case "block":
      return blockView(h, chat, entry.block, entry.scope, turnEnded, false);
    case "item":
      return itemView(h, chat, entry.item, { turnEnded, note: false, displays: false });
    case "group":
      return [WorkGroup(h, { key: `group:${entry.key}`, props: { chat, group: entry, turnEnded } })];
  }
}

/** What a fold's calls show the reader (`ToolViews`' `display`): one call's, or a run of one tool's its view draws together. */
function displayEntryView(h: LiveH, chat: Chat, entry: DisplayEntry, running: boolean): Piece {
  if (entry.kind === "one") {
    const block = entry.block;
    return ToolDisplay(h, {
      key: `display:${entry.key}`,
      props: { chat, id: block.call.id, name: block.call.name, args: block.call.arguments, result: block.result, state: toolStateOf(block.result, running) },
    });
  }
  return ToolDisplays(h, {
    key: `displays:${entry.key}`,
    props: {
      chat,
      name: entry.name,
      calls: entry.blocks.map((block) => ({
        id: block.call.id,
        name: block.call.name,
        args: block.call.arguments,
        result: block.result,
        state: toolStateOf(block.result, running),
      })),
    },
  });
}

type WorkRun = Extract<TurnEntry, { kind: "work" }>;

/**
 * A run of folded work, through the `chat.work` part: its rows, with calls made one after another gathered under a
 * `chat.work-group` line, and in the running turn's live run, its streaming steps at the end (those of `drafting`, the
 * turn's id). Each run of a running turn stays open until the turn ends, unless the reader closed it, so a steer
 * joining between two runs moves nothing above it.
 */
const WorkFold = view<{ readonly chat: Chat; readonly work: WorkRun; readonly running: boolean; readonly drafting: string | undefined }>(
  "ChatWorkFold",
  (h, props) => {
    const { chat, work } = props;
    const live = work.live === true;
    const entries = workEntries(work.items, (name) => chat.toolView(name)?.action);
    const steps = live && props.drafting !== undefined ? chat.steps().filter((step) => step.turnId === props.drafting) : NONE;
    return ChatWork(h, {
      steps: work.items.filter((item) => item.kind !== "user" && item.kind !== "compaction").length,
      tools: work.tools,
      failed: work.failed,
      duration: live ? Math.max(0, chat.now() - work.since) : work.duration,
      live,
      open: chat.isOpen(work.key, props.running),
      onToggle: () => chat.toggle(work.key, props.running),
      children: [
        ...entries.flatMap((entry) => workEntryView(h, chat, entry, !props.running)),
        ...steps.map((step) => Draft(h, { key: `draft:${step.stepId}`, props: { chat, stepId: step.stepId } })),
      ],
    });
  },
);

/**
 * A run of folded work and, after it, open or closed, what its calls show the reader (`ToolViews`' `display`), above
 * the answer. Each display is keyed by its call, so a page drawn while the turn ran stays as it is (not loaded again)
 * as the fold is made again; a run of one tool's calls its view draws together (`displays`) is one entry.
 */
function workRunView(h: LiveH, chat: Chat, work: WorkRun, running: boolean, drafting: string | undefined): Piece[] {
  const displays = displayEntries(
    displayedCalls(work.items, (name) => {
      const found = chat.toolView(name);
      return found?.display === undefined ? undefined : { live: found.live === true };
    }),
    (name) => chat.toolView(name)?.displays !== undefined,
  );
  return [
    WorkFold(h, { key: `work:${work.key}`, props: { chat, work, running, drafting } }),
    ...displays.map((entry) => displayEntryView(h, chat, entry, running)),
  ];
}

/** The default `chat.work` part: a turn's work as one quiet line, "Working for 12s" while it runs and "Worked for 35s" after, that opens to the steps. */
const WorkView = view<ChatWorkProps>("ChatWorkView", (h, props) => {
  const verb = props.live ? "Working" : "Worked";
  const label = props.duration === undefined ? verb : `${verb} for ${props.live ? formatElapsed(props.duration) : formatDuration(props.duration)}`;
  return h.div.class("work", props.open && "open", props.live === true && "live").children(
    h.button
      .class("work-head")
      .attr("aria-expanded", String(props.open))
      .on("click", () => (props.onToggle(), undefined))
      .children(
        h.span.class("work-label").children(label),
        ...(props.failed > 0
          ? [h.span.class("work-sep").attr("aria-hidden", "true").children("·"), h.span.class("work-failed").children(`${props.failed} failed`)]
          : []),
        ChevronIcon(h, { class: "chevron" }),
      ),
    props.open ? h.div.class("work-body").children(props.children) : null,
  );
});

/**
 * The default `chat.work-group` part: calls made one after another as one line, what they did, that opens to them.
 * Its icon is their tools' when they share one (`ToolViews`).
 */
const workGroupView = (slots: SlotsService) =>
  view<ChatWorkGroupProps>("ChatWorkGroupView", (h, props) => {
    const icons = new Set(props.tools.map((name) => slots.get(ToolViews, name)?.icon));
    const [only] = icons;
    const icon = icons.size === 1 && only !== undefined ? only : "hammer";
    return h.div.class("work-group", props.open && "open").children(
      h.button
        .class("row-head work-group-head")
        .attr("aria-expanded", String(props.open))
        .on("click", () => (props.onToggle(), undefined))
        .children(
          h.span.class("row-icon").children(Icon(h, { name: icon })),
          h.span
            .class("row-label")
            .children(
              h.span.class("work-group-summary").children(props.summary),
              ...(props.failed > 0
                ? [h.span.class("work-sep").attr("aria-hidden", "true").children("·"), h.span.class("work-failed").children(`${props.failed} failed`)]
                : []),
            ),
          h.span.class("row-time").children(new Date(props.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })),
          ChevronIcon(h, { class: "chevron row-chevron" }),
        ),
      props.open ? h.div.class("work-group-body").children(props.children) : null,
    );
  });

/** The default `chat.working` part. */
const WorkingView = view<ChatWorkingProps>("ChatWorkingView", (h, props) =>
  h.div
    .class("chat-working")
    .children(
      h.span.class("pulse").attr("data-motion", ""),
      "Working",
      props.startedAt ? h.span.class("working-time").children(formatElapsed(props.now - props.startedAt)) : null,
    ),
);

/**
 * A turn; `running` when it is the one the session is running now. `drafting`: its id, when its live run of work shows
 * its streaming steps. The last turn ends with the steers sent and not yet placed (`steers`), after the step under way,
 * where the turn places them once that step ends, unless its streaming steps are drawn after it. `measure`: the turn
 * window's, which keeps its size while it is drawn.
 */
const Turn = view<{
  readonly chat: Chat;
  readonly turn: TurnView;
  readonly running: boolean;
  readonly drafting: string | undefined;
  readonly steers: QueuePlaces["joining"];
  readonly measure: (element: HTMLElement) => () => void;
}>("ChatTurn", (h, props) => {
  const { chat, turn } = props;
  const ended = turn.end !== undefined;
  /** The last model call's error, which its stop note already shows. */
  const last = [...turn.items].reverse().find((item): item is AssistantItem => item.kind === "assistant");
  const lastError = last?.message.stopReason === "error" ? last.message.errorMessage : undefined;
  const folded = chat.config.foldWork ? (foldTurn(turn) ?? (props.running ? foldRunning(turn) : undefined)) : undefined;
  /** The prompt that starts the turn: the user items after it are steers, each with its own place on the prompt rail. */
  const opening = turn.items.find((item) => item.kind === "user")?.id;
  const markOf = (item: Item) => (item.kind === "user" && item.id !== opening ? markKey(turn, item) : undefined);
  // A fold makes new entries each time the turn changes: keyed by entry key, what stays in view stays mounted.
  const body =
    folded === undefined
      ? turn.items.flatMap((item) => itemView(h, chat, item, { turnEnded: ended, mark: markOf(item) }))
      : folded.flatMap((entry) =>
          entry.kind === "work"
            ? workRunView(h, chat, entry, props.running, props.drafting)
            : itemView(h, chat, entry.item, { turnEnded: ended, note: entry.note, mark: markOf(entry.item) }),
        );
  const error = turn.end?.reason === "error" && turn.end.error !== lastError ? turn.end.error : undefined;
  return h.section
    .class("turn")
    .attrs({ "data-turn": turn.key, "data-mark": turn.key, "data-end": turn.end?.reason })
    .onMount(ref(props.measure))
    .children(
      ...body,
      error ? ErrorNote(h, error) : null,
      ended ? ChatTurnFooter(h, { turn, answer: answerText(turn) }) : null,
      turn.end?.reason === "cancelled" ? h.div.class("turn-interrupted").children(h.span(XIcon(h), "Interrupted")) : null,
      ...props.steers.map((steer) => PendingSteer(h, { key: `steer:${steer.requestId}`, props: { chat, steer } })),
    );
});

/**
 * A steer sent and not yet placed, where it will join, as it will show once placed; until then it can be withdrawn. A
 * plugin's notice (`QueuedPrompt.source`) shows as the context line it will be, with no place on the prompt rail.
 */
const PendingSteer = view<{ readonly chat: Chat; readonly steer: QueuePlaces["joining"][number] }>("ChatPendingSteer", (h, props) => {
  const { steer } = props;
  if (steer.source !== undefined)
    return ContextLine(h, steer.source, steer.display ?? steer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"));
  return h.div
    .class("steer-pending")
    .attr("data-mark", pendingMark(steer.requestId))
    .children(
      h.button
        .class("icon-button steer-withdraw")
        .attrs({ type: "button", "aria-label": "Withdraw the steer", "data-tip": "Withdraw: the turn has not taken it yet" })
        .on("click", run(WithdrawSteer.make({ requestId: steer.requestId })))
        .children(XIcon(h)),
      ChatUser(h, { content: steer.content, steer: true }),
    );
});

/** A block of a streaming step, as the nodes it draws. */
function draftBlockView(h: LiveH, chat: Chat, block: DraftBlock, stepId: string, index: number, live: boolean): Piece {
  switch (block.kind) {
    case "text":
      return Markdown(h, { text: block.text, streaming: true }, { key: `md:${index}` });
    case "thinking":
      return Thinking(h, { key: `thought:${index}`, props: { chat, id: `${stepId}:${index}`, text: block.text, live } });
    case "tool":
      return ToolCard(h, {
        key: `tool:${index}`,
        props: {
          chat,
          id: block.id || `${stepId}:${index}`,
          before: `${stepId}:${index}`,
          name: block.name,
          args: parseDraftArgs(block),
          partial: block.args,
          state: "queued",
        },
      });
  }
}

/**
 * A step as it streams: the one view that draws with each of its deltas. Its blocks keep their place by where they
 * start. It reads the live state directly: served as a query, each delta took one hop more on its way to the page, and
 * only one step streams at a time, so no other step's draw was spared.
 */
const Draft = view<{ readonly chat: Chat; readonly stepId: string }>("ChatDraft", (h, props) => {
  const draft = props.chat.draft(props.stepId);
  if (draft === undefined) return nothing(h);
  return h.div
    .class("assistant draft")
    .attrs({ "aria-live": "polite", "aria-busy": "true" })
    .children(
      ...draftEntries(draft).map((entry) => draftBlockView(h, props.chat, entry.block, draft.stepId, entry.index, entry.live)),
      draft.error ? ErrorNote(h, draft.error) : null,
    );
});

/**
 * The space of turns left out (`Frame`), as tall as they are: kept out of scroll anchoring, so the browser anchors on
 * a turn. It says how the turn before it ended (`data-end`), as that turn would, for the line between turns.
 */
const space = (h: LiveH, key: string, height: number, before: TurnView | undefined): Piece =>
  h.div
    .key(key)
    .class("transcript-space")
    .attrs({ "aria-hidden": "true", "data-end": before?.end?.reason })
    .style({ height: `${height}px` });

/**
 * The chat transcript for the active session: the turns its turn window draws (`TurnWindow.frame`), every one in a
 * short thread, the rest as space; after them what streams and waits.
 */
const Transcript = view<{ readonly chat: Chat; readonly turnWindow: TurnWindow }>("ChatTranscript", (h, props) => {
  const { chat, turnWindow } = props;
  const { threads } = chat;
  const frame = turnWindow.frame();
  const turns = frame.turns;
  const steps = chat.steps();
  const last = turns.at(-1);
  /** The turn the session is running now: the last, while the session is busy and the turn has not ended. */
  const running = threads.busy() && last !== undefined && last.end === undefined ? last : undefined;
  /** The running turn's id, when its live fold shows its streaming steps and how long it has run. */
  const folding = chat.config.foldWork ? running?.turnId : undefined;
  const loose = steps.filter((step) => step.turnId !== folding);
  /**
   * Steers the running turn has yet to place (`queuePlaces`' `joining`), which join after the step that streams: at the
   * end of the last turn, or after its steps drawn loose. What a stopped turn left waits in the composer's queue.
   */
  const steers = queuePlaces(threads).joining;
  // Shown for the whole turn, not only between steps (a line that came and went with each step made the transcript jump), unless its live fold says it.
  const working = threads.busy() && folding === undefined;
  const turnStarted = last !== undefined && last.end === undefined ? last.startedAt : undefined;
  const drawn: Piece[] = [];
  let previous = 0;
  for (const run of frame.runs) {
    if (run.start > previous) drawn.push(space(h, previous === 0 ? "space:top" : `space:${run.start}`, run.before, turns[run.start - 1]));
    for (let index = run.start; index < run.end; index++) {
      const turn = turns[index]!;
      drawn.push(
        Turn(h, {
          key: `turn:${turn.key}`,
          props: {
            chat,
            turn,
            running: turn === running,
            drafting: turn.turnId !== undefined && turn.turnId === folding ? turn.turnId : undefined,
            steers: turn === last && loose.length === 0 && steers.length > 0 ? steers : NONE,
            measure: turnWindow.measure,
          },
        }),
      );
    }
    previous = run.end;
  }
  if (previous < turns.length) drawn.push(space(h, "space:end", frame.after, undefined));
  return h.div
    .class("transcript")
    .attr("data-thread", threads.activeId())
    .children(
      ...drawn,
      ...loose.map((step) => Draft(h, { key: `draft:${step.stepId}`, props: { chat, stepId: step.stepId } })),
      ...(loose.length > 0 ? steers.map((steer) => PendingSteer(h, { key: `steer:${steer.requestId}`, props: { chat, steer } })) : []),
      working ? ChatWorking(h, { startedAt: turnStarted, now: chat.now() }) : null,
    );
});

/** The steps streaming now, by their ids: equal while the same steps stream, so their readers skip each delta. */
const sameSteps = (a: readonly StreamingStep[], b: readonly StreamingStep[]) =>
  a.length === b.length && a.every((step, index) => step.stepId === b[index]!.stepId && step.turnId === b[index]!.turnId);

/**
 * The session as a conversation, projected from its log. Tool calls render
 * through the `chat.tools` slot when a plugin fills it for that tool.
 */
export default defineWebPlugin({
  id: "threads.transcript",
  styles,
  config: ChatConfig,
  requires: { client: Client, threads: Threads, router: Router, slots: Slots, webPlugins: WebPlugins, notify: Notify },
  setup: ({ client, threads, router, slots, webPlugins, notify }, plugin) => {
    // The reader's choices of what is open survive draws (a turn left out and drawn again) and thread switches while the
    // plugin runs. They are plain data, the lately visited threads' (`keptByThread`); each disclosure drawn reads them
    // through an atom of its own, so opening one draws only what shows it, and the registry lets it go once undrawn.
    const choices = keptByThread<boolean>(CHOSEN_THREADS);
    const disclosure = Atom.family((id: string) => {
      const [thread, key] = JSON.parse(id) as [string, string];
      return Atom.writable(
        () => choices.get(thread, key),
        (context, open: boolean | undefined) => {
          if (open !== undefined) choices.set(thread, key, open);
          context.setSelf(open);
        },
      );
    });
    const openState = (key: string) => disclosure(JSON.stringify([threads.activeId() ?? "", key]));
    let projector = createProjector();
    let projectedFor: string | undefined;
    const transcript = memo(() => {
      if (projectedFor !== threads.activeId()) {
        projector = createProjector();
        projectedFor = threads.activeId();
      }
      return projector(threads.branch());
    });
    const pending = memo(() => pendingToolCalls(transcript()));
    const steps = memo((): readonly StreamingStep[] => threads.live().drafts.map((draft) => ({ turnId: draft.turnId, stepId: draft.stepId })), {
      equals: sameSteps,
    });
    /** Opens the find bar of the transcript shown, if one is. */
    const findOpen = ownState<(() => void) | undefined>(undefined);
    const setFind = (open: (() => void) | undefined) => set(findOpen, () => open);
    const now = createNow(1000, threads.busy);
    // A call's start, kept across its streamed and logged rows so its timer does not restart when the message lands: the
    // calls drawn lately, by thread (a streamed call's place, `before`, is its thread's own).
    const firstSeen = keptByThread<number>(CHOSEN_THREADS, SEEN_CALLS);
    const chat: Chat = {
      threads,
      router,
      config: plugin.config,
      turns: () => transcript().turns,
      isOpen: (key, fallback) => get(openState(key)) ?? fallback,
      toggle: (key, fallback) => {
        const open = openState(key);
        set(open, !(peek(open) ?? fallback));
      },
      pending,
      seen: (id, before) => {
        const thread = untrack(threads.activeId) ?? "";
        const at = firstSeen.get(thread, id) ?? (before === undefined ? undefined : firstSeen.get(thread, before)) ?? Date.now();
        firstSeen.set(thread, id, at);
        return at;
      },
      now,
      steps,
      draft: (stepId) => threads.live().drafts.find((draft) => draft.stepId === stepId),
      withdraw: plugin.action("withdraw a steer", (requestId: string) => threads.withdraw(requestId)),
      after: (ms, run) => plugin.after(ms, run, { name: "locate prompts" }),
      toolView: (name) => slots.get(ToolViews, name),
      contextView: (source) => slots.get(ContextViews, source),
    };
    // Its own parts' defaults, in the phase `default`: any plugin replaces one by adding one of its own.
    const part = <P extends Record<string, any>>(slot: Part<P>, component: SlotComponent<P>) =>
      slots.add(slot, { id: `chat.${slot.name.slice("part.chat.".length)}`, phase: "default", component });
    part(ChatUserPart, UserView);
    part(ChatThinkingPart, ThinkingView);
    part(ChatToolPart, toolView({ client, threads, slots }));
    part(ChatWorkPart, WorkView);
    part(ChatWorkGroupPart, workGroupView(slots));
    part(ChatWorkingPart, WorkingView);
    part(ChatTurnFooterPart, TurnFooter);
    // After the composer's "Edit from here" (10).
    slots.add(PromptActions, { id: "chat.copy-prompt", order: 20, component: CopyPrompt });
    slots.add(PromptActions, { id: "chat.prompt-link", order: 30, component: copyLink(threads) });
    // Before a view added without an order (0), whatever its plugin's id: a thread opens on its transcript.
    slots.add(Views, {
      id: "transcript",
      order: -10,
      title: "Thread",
      icon: iconView("chat"),
      composer: true,
      // Its pending steers act through Effect UI: withdrawing one is a Command, performed here.
      component: provide(
        view("ChatTranscriptView", (h) =>
          ChatView(h, { props: { chat, findWith: setFind, transcript: (h, turnWindow) => Transcript(h, { key: "transcript", props: { chat, turnWindow } }) } }),
        ),
        perform(WithdrawSteer, ({ requestId }) => chat.withdraw(requestId)),
      ),
    });
    addSettings(slots, webPlugins, notify, plugin.id, plugin.config);
    slots.add(Actions, {
      id: "thread.find",
      order: 15,
      title: "Find in thread",
      category: "Thread",
      keywords: ["search"],
      icon: iconView("search"),
      keys: "mod+f",
      when: () => get(findOpen) !== undefined,
      run: () => get(findOpen)?.(),
    });
  },
});
