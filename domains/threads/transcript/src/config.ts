import { Effect, Schema } from "effect";
import type { ContextView, StepDraft, ThreadsService, ToolView, TurnView } from "@lemma/threads";
import type { Accessor, RouterService } from "@lemma/web";

/** The chat's settings. */
export const ChatConfig = Schema.Struct({
  expandTools: Schema.Boolean.pipe(Schema.withDecodingDefaultType(Effect.sync(() => false))).annotate({
    title: "Open tool calls",
    description: "Show every tool call's arguments and output instead of one quiet line.",
  }),
  foldWork: Schema.Boolean.pipe(Schema.withDecodingDefaultType(Effect.sync(() => true))).annotate({
    title: "Fold finished work",
    description: "Once a turn ends, fold its thinking and tool calls into one line above the answer, and one more after each steer or compaction.",
  }),
  promptRail: Schema.Boolean.pipe(Schema.withDecodingDefaultType(Effect.sync(() => true))).annotate({
    title: "Prompt rail",
    description:
      "Mark each of your prompts beside the chat, when there is room for them and a mouse or trackpad: point at one to preview it, click to go to it.",
  }),
});

/** A step streaming now, by its ids: what changes only when a step starts or ends, not with each delta. */
export interface StreamingStep {
  readonly turnId: string;
  readonly stepId: string;
}

/** What the chat's pieces share. */
export interface Chat {
  readonly threads: ThreadsService;
  readonly router: RouterService;
  readonly config: typeof ChatConfig.Type;
  /** The open thread's turns, projected from its log. */
  readonly turns: Accessor<readonly TurnView[]>;
  readonly isOpen: (key: string, fallback: boolean) => boolean;
  readonly toggle: (key: string, fallback: boolean) => void;
  readonly pending: () => ReadonlySet<string>;
  /**
   * When the tool call with this id first showed, streamed or logged, in ms
   * since the epoch. `before` is what the call was shown as before its id
   * arrived (its place in the stream): the call keeps that time.
   */
  readonly seen: (id: string, before?: string) => number;
  /** The time, ticking each second while a turn runs, for elapsed-time labels. */
  readonly now: () => number;
  /** The steps streaming now, in order. A view that reads this draws again when one starts or ends, not with each delta. */
  readonly steps: Accessor<readonly StreamingStep[]>;
  /** The streaming step with this id, as it is now: a view that reads it draws again with each of its deltas. */
  readonly draft: (stepId: string) => StepDraft | undefined;
  /** Withdraws a steer the running turn has not placed yet, as the plugin's action. */
  readonly withdraw: (requestId: string) => void;
  /** Runs `run` once after `ms`, as the plugin's timer; returns its cancel. */
  readonly after: (ms: number, run: () => void) => () => void;
  /** How calls to a tool show, when its plugin says (`ToolViews`). */
  readonly toolView: (name: string) => ToolView | undefined;
  /** How a plugin's `context` events show (`ContextViews`), by the plugin's id. */
  readonly contextView: (source: string) => ContextView | undefined;
}
