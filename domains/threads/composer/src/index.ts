import { Effect, Schema } from "effect";
import { newRequestId } from "@lemma/agent/prompt";
import { IMAGE_TYPES } from "@lemma/llm";
import type { QueuedPrompt } from "@lemma/agent";
import type { ImageContent } from "@lemma/llm";
import { formatKeys, listKey, matchesKeys, modKey, quickKey } from "@lemma/web/keys";
import { createQuickHold } from "@lemma/web/quick-pick";
import {
  applySuggestion,
  ComposerActions,
  ComposerControls,
  ComposerNotices,
  ComposerQueuedPart,
  ComposerRegion,
  ComposerSuggestionPart,
  ComposerTakeovers,
  PromptActions,
  PromptCommands,
  Threads,
  ThreadsActionIds,
  ComposerQueued,
  ComposerSuggestionView,
  promptBases,
  queuePlaces,
  ThreadHolds,
  TurnOptionSources,
} from "@lemma/threads";
import type {
  ComposerActionProps,
  ComposerQueuedProps,
  ComposerSuggestion,
  ComposerSuggestionProps,
  PromptActionProps,
  PromptInfo,
  ThreadsService,
} from "@lemma/threads";
import { Actions } from "@lemma/actions";
import { Models } from "@lemma/llm/web";
import { SectionIds, SettingsGroups, configSetting } from "@lemma/settings";
import {
  Client,
  Notify,
  Router,
  Slots,
  WebPlugins,
  defineWebPlugin,
  Contained,
  Each,
  Highlighted,
  Isolated,
  batch,
  effect,
  latest,
  local,
  memo,
  on,
  onCleanup,
  owned,
  peek,
  ref,
  set,
  ownSignal,
  untrack,
  view,
} from "@lemma/web";
import { ThreadRoute } from "@lemma/sessions";
import { Workspace } from "@lemma/workspace/web";
import type { ModelsService } from "@lemma/llm/web";
import type { Accessor, ClientService, LiveH, NotifyService, RouterService, SlotsService, WebPluginContext } from "@lemma/web";
import type { WorkspaceService } from "@lemma/workspace/web";
import { ChatIcon, ChevronDownIcon, ImageIcon, LogIcon, Segmented, SendIcon, SettingRow, StopIcon, UndoIcon, XIcon, iconView } from "@lemma/look";
import { plural } from "@lemma/web/format";
import { commandTurn } from "./command.ts";
import { createCompletion, ghostText } from "./completion.ts";
import { draftsOf, dropRetry, keepDraft, lostOnReload, returned, unsent } from "./drafts.ts";
import type { Drafts, Prompt } from "./drafts.ts";
import { promptOf, recallTarget, sentPrompts } from "./history.ts";
import type { SentPrompt } from "./history.ts";
import { leftOutWarnings, readImage, sortFiles, unreadWarning } from "./images.ts";
import { own } from "./own.ts";
import { createSender } from "./sender.ts";
import type { Rewrite, WhenBusy as SendWhenBusy } from "./sender.ts";
import { noSends, Target, targetThread } from "./sends.ts";
import { createStopKey, stopKeys } from "./stop.ts";
import { holds, noChoices, release as releasing, take as taking } from "./takeover.ts";
import styles from "./composer.css?inline";

const ComposerConfig = Schema.Struct({
  send: Schema.Literals(["enter", "mod+enter"])
    .pipe(Schema.withDecodingDefaultType(Effect.sync(() => "enter" as const)))
    .annotate({
      title: "Send with",
      description: "enter: Enter sends and Shift+Enter starts a new line. mod+enter: ⌘Enter (Ctrl+Enter) sends and Enter starts a new line.",
    }),
  whenBusy: Schema.Literals(["steer", "queue"])
    .pipe(Schema.withDecodingDefaultType(Effect.sync(() => "steer" as const)))
    .annotate({
      title: "While a turn runs",
      description:
        "steer: sending joins the running turn after its current step. queue: sending waits for the running turn to end, and goes as the next turn. Alt with the send key does the other.",
    }),
  stop: Schema.Literals(["escape-twice", "escape"])
    .pipe(Schema.withDecodingDefaultType(Effect.sync(() => "escape-twice" as const)))
    .annotate({
      title: "Stop with",
      description: "escape-twice: Escape twice within a second stops the running turn. escape: Escape once does.",
    }),
});

const noPrompt = { text: "", images: [] } as const;

/**
 * A queued prompt in a line: its text, whitespace collapsed, or what it attaches. A plugin's notice, held for the next
 * prompt, is its plugin's, then what it shows (`QueuedPrompt.display`).
 */
const preview = (prompt: QueuedPrompt): string => {
  const text = prompt.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (prompt.source !== undefined) return `${prompt.source} · ${prompt.display ?? text}`;
  const images = prompt.content.filter((part) => part.type === "image").length;
  return text || (images === 1 ? "An image" : `${images} images`);
};

/** A press on `element` keeps the focus, and so the cursor, where it is (in the prompt): native, as it cancels the press. */
const holdFocus = (element: HTMLElement) => {
  const press = (event: MouseEvent) => event.preventDefault();
  element.addEventListener("mousedown", press);
  return () => element.removeEventListener("mousedown", press);
};
const keepFocus = ref<HTMLElement>(holdFocus);

/** A key for each attached image, so its row, and the focus in it, stays as others go. */
const imageKeys = new WeakMap<object, string>();
let nextImage = 0;
const imageKey = (image: ImageContent): string => {
  let found = imageKeys.get(image);
  if (found === undefined) imageKeys.set(image, (found = `image-${nextImage++}`));
  return found;
};

let nextComposer = 0;

type ComposerConfigType = typeof ComposerConfig.Type;

/**
 * A draft changed under the box, by the sender (a prompt went out of it, or came back refused) or by "Edit from here"
 * (with where the cursor goes: after the prompt put back). A composer showing `key` shows it again.
 */
interface Rewritten {
  readonly key: string;
  readonly why: Rewrite | "edited";
  readonly cursor?: number | undefined;
}

interface Deps {
  readonly config: ComposerConfigType;
  readonly client: ClientService;
  readonly threads: ThreadsService;
  readonly models: ModelsService;
  readonly workspace: WorkspaceService;
  readonly notify: NotifyService;
  readonly slots: SlotsService;
  readonly router: RouterService;
  readonly drafts: Drafts;
  /** The plugin's handle: what the composer starts (its actions, its timers) is the plugin's. */
  readonly plugin: WebPluginContext<ComposerConfigType>;
  /** Sends the drafts, one prompt at a time in each, whichever composer shows them (`createSender`). */
  readonly sender: Sender;
  readonly setFocus: (focus: (() => void) | undefined) => void;
  /** The queue above the box shows its prompts, or only its header: one choice for every thread, while the plugin runs. */
  readonly queueOpen: Accessor<boolean>;
  readonly setQueueOpen: (open: boolean) => void;
  /** The last draft changed under the box (`Rewritten`). */
  readonly rewritten: Accessor<Rewritten | undefined>;
}

type Sender = ReturnType<typeof createSender>;

/** Whether `node` is `within` or in it: a drag leaving for it has not left. */
const inside = (within: Element, node: EventTarget | null): boolean => node instanceof Node && within.contains(node);

/**
 * One composer's state and what it does, made once when it is first drawn (`owned`), and ended when it goes. Its text
 * box is heard natively (`attachInput`): the keys it handles need the event itself.
 */
function makeComposer(deps: Deps) {
  const { client, threads, models, notify, slots, router, drafts, sender, plugin } = deps;
  /**
   * The thread the address names while the list has yet to show it (a reload of its page): the box holds its draft,
   * and sends nothing until it shows, as where a prompt goes is not known yet.
   */
  const awaited = () => (threads.loaded() ? undefined : router.matchOf(ThreadRoute)?.params.id);
  const draftKey = () => threads.activeId() ?? awaited() ?? "";
  const saved = drafts.get(draftKey());
  // The instance's own (`own`): gone when it unmounts. What outlives it (drafts, sends) is the plugin's.
  const [text, setText] = own(saved?.text ?? "");
  const [images, setImages] = own<readonly ImageContent[]>(saved?.images ?? []);
  /** Files are dragged over the form: it shows it takes them. Each `dragover` says so again; leaving the form, or a drop anywhere, ends it. */
  const [dragging, setDragging] = own(false);
  let input: HTMLTextAreaElement | undefined;
  let attachments: HTMLElement | undefined;
  let suggestionList: HTMLElement | undefined;
  const [cursor, setCursor] = own(0);
  const [focused, setFocused] = own(false);
  /** The takeover holding the open thread (`ComposerTakeovers`), whether or not the person keeps the box for now. */
  const holder = memo(() => {
    const id = threads.activeId();
    return id === undefined ? undefined : slots.list(ComposerTakeovers).find((item) => item.sessionId() === id);
  });
  const [choices, setChoices] = own(noChoices);
  /** A prompt of this thread's is going out: only this thread's, as each draft sends on its own. */
  const sending = () => sender.sending(draftKey());
  /** The takeover the text box and the send button are given to (`holds`). */
  const taken = memo(() => {
    const item = holder();
    return item !== undefined && holds(choices(), item.key(), unsent({ text: text(), images: images() }) || sending()) ? item : undefined;
  });
  const release = () => {
    const item = holder();
    if (item !== undefined) setChoices((current) => releasing(current, item.key()));
  };
  const take = () => {
    const item = holder();
    if (item !== undefined) setChoices((current) => taking(current, item.key()));
  };
  /** What the text box shows: the takeover's text while there is one, else the thread's draft. */
  const boxText = () => taken()?.text() ?? text();
  const syncCursor = () => setCursor(input?.selectionStart ?? boxText().length);
  /**
   * The prompt sent in this thread that Up or Down brought back (its place, oldest first), while the composer holds it
   * unchanged: an edit (`edited`), a send, or another thread forgets it. Until then it is history being read, not a
   * draft, and opens no completion menu for a word in it.
   */
  const [recalled, setRecalled] = own<SentPrompt & { readonly at: number }>();
  const completion = createCompletion(slots, boxText, cursor, () => focused() && recalled() === undefined && taken()?.readOnly?.() !== true);
  /** The box is at its tallest and scrolls: the ghost, drawn over it unscrolled, would be out of place, so none shows. */
  const [scrolls, setScrolls] = own(false);
  /** Muted after the cursor while it ends the prompt (`ghostText`); Tab takes the suggestion. */
  const ghost = memo(() => {
    const word = completion.match();
    if (word === undefined || taken() !== undefined || scrolls()) return "";
    const active = completion.open() ? completion.items()[completion.active()]?.suggestion : undefined;
    return ghostText(boxText(), word, cursor(), active, completion.groups());
  });
  const listId = `composer-${nextComposer++}`;
  const optionId = (index: number) => `${listId}-${index}`;
  const queueId = `${listId}-queue`;

  /**
   * Runs `run` once `drawn` holds, the page having drawn what changed: a draw lands a moment after the change, so it
   * looks again a few times. Returns what stops it looking.
   */
  const whenDrawn = (drawn: () => boolean, run: () => void, tries = 10): (() => void) => {
    if (drawn() || tries === 0) {
      run();
      return () => {};
    }
    let stop = plugin.after(16, () => {
      stop = whenDrawn(drawn, run, tries - 1);
    });
    return () => stop();
  };
  // The active suggestion stays in view as the arrow keys move through a long list.
  effect(() => {
    const id = optionId(completion.active());
    if (!completion.open()) return;
    const option = () => suggestionList?.querySelector(`#${CSS.escape(id)}`);
    onCleanup(
      whenDrawn(
        () => option()?.getAttribute("aria-selected") === "true",
        () => option()?.scrollIntoView({ block: "nearest" }),
      ),
    );
  });

  /** The text the box was last fitted to: what it types is fitted at once, and need not be when it comes back. */
  let fitted: string | undefined;
  /** The box is as tall as its text, up to 40% of the window. Measuring it is a layout of the page. */
  const resize = () => {
    if (input === undefined) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, Math.round(window.innerHeight * 0.4))}px`;
    setScrolls(input.scrollHeight > input.clientHeight + 1);
    fitted = input.value;
  };
  /**
   * The text box shows what it should now (`boxText`). The composer writes the box's value itself, never the page: a
   * value the page controlled would be put back as last drawn a frame after each key, and a draw can come later than
   * that, so keys typed before it would be lost. Written at once, what is measured or placed in it (its height, the
   * cursor) follows the text.
   */
  const show = () => {
    const shown = boxText();
    if (input !== undefined && input.value !== shown) input.value = shown;
  };
  /** The box fits what it shows; with `again`, even the text it was fitted to (it looks otherwise: a takeover's). */
  const fit = (again = true) =>
    queueMicrotask(() => {
      show();
      if (again || input?.value !== fitted) resize();
    });
  /**
   * Once the text just set is in place: the cursor goes to `at`, the box fits the text (unless `fit` already did), and
   * with `focus` takes the focus.
   */
  const settle = (at: number, focus: boolean) =>
    queueMicrotask(() => {
      if (input === undefined) return;
      show();
      if (focus) input.focus();
      input.setSelectionRange(at, at);
      syncCursor();
      if (input.value !== fitted) resize();
    });
  /** Shows `prompt` in the box, the cursor at `at` (its end unless given). */
  const load = (prompt: Prompt, at = prompt.text.length, focus = false) => {
    batch(() => {
      setText(prompt.text);
      setImages(prompt.images);
      setCursor(at);
    });
    settle(at, focus);
  };

  /** The draft the box shows: another thread's, or the new-thread page's. The thread an address named, once listed, is the same. */
  const shownKey = memo(draftKey);
  effect(
    on(
      shownKey,
      (key, before) => {
        // Written on the new-thread page before its thread was there (the list loading, the thread being made): the
        // blank thread it lands on takes it.
        const early = drafts.get("");
        if (before === "" && key !== "" && early !== undefined && unsent(early) && threads.blank() && !unsent(drafts.get(key) ?? noPrompt)) {
          drafts.set(key, early);
          drafts.set("", undefined);
        }
        setRecalled(undefined);
        load(drafts.get(key) ?? noPrompt, undefined, true);
      },
      { defer: true },
    ),
  );
  // Every change is kept with its thread, for when the composer shows it again; a retry id stays until the person edits.
  effect(
    on(
      () => [text(), images()] as const,
      ([text, images]) => keepDraft(drafts, draftKey(), { text, images }, recalled() !== undefined),
      { defer: true },
    ),
  );
  // Taken or let go, or the takeover's text changed (another of its questions): the box fits what it now shows. Text
  // the box typed it was fitted to as it typed it.
  effect(
    on(
      () => [taken(), boxText()] as const,
      ([item], before) => fit(item !== before?.[0]),
      { defer: true },
    ),
  );
  /** The person changed the prompt: sending it is a new submission, not a retry of the last one, and no prompt brought back. */
  const edited = () => {
    setRecalled(undefined);
    dropRetry(drafts, draftKey());
  };

  /** Sent while a takeover waits, the person's own prompt answers in its place: it lets the takeover go. */
  const releaseWaiting = () => {
    const waiting = holder();
    if (waiting !== undefined) setChoices((current) => releasing(current, waiting.key()));
  };
  // The thread's draft changed under the box: the box shows it. A prompt that went out leaves it, and lets a waiting
  // takeover go; one refused comes back with the cursor at its end and its completions dismissed, as Escape does, so
  // they do not cover the notice saying why; one put back to edit ("Edit from here") has the cursor after it, and the focus.
  effect(
    on(
      deps.rewritten,
      (change) => {
        if (change === undefined || change.key !== draftKey()) return;
        setRecalled(undefined);
        if (change.why === "sent") releaseWaiting();
        load(drafts.get(change.key) ?? noPrompt, change.cursor, change.why === "edited");
        if (change.why !== "edited") completion.dismiss();
      },
      { defer: true },
    ),
  );

  /**
   * The prompts waiting for a turn of their own, shown over the box (`queuePlaces`' `next`): a steer for the running
   * turn has no row, as the conversation shows it where it will join, but with no turn running, what a stopped one left
   * waits here for the next prompt, steers too.
   */
  const places = memo(() => queuePlaces(threads));
  const queued = () => places().next;

  const acceptsImages = () => models.selected()?.input.includes("image") ?? true;
  /** What sending does while a turn runs: what `whenBusy` says, or with Alt (`other`) the other. */
  const busyMode = (other = false): SendWhenBusy => ((deps.config.whenBusy === "steer") !== other ? "steer" : "follow-up");

  /** Connected, with the thread shown known, nothing going out in it, and something in the box to send. */
  const canSend = () => awaited() === undefined && sender.canSend(draftKey(), { text: text(), images: images() });
  /**
   * The box's prompt goes out of its draft, to where it goes as the person sends it (`Target`), fixed now: this
   * thread, a blank one's first prompt (which may start in a worktree of its own), or a new thread in the background. A
   * prompt brought back from history becomes the draft it sends.
   */
  const sendPrompt = (whenBusy: SendWhenBusy, background = false) => {
    const key = draftKey();
    const held = { text: text(), images: images() };
    if (!client.connected() || !unsent(held) || awaited() !== undefined) return;
    setRecalled(undefined);
    keepDraft(drafts, key, held, false);
    const blank = threads.blank();
    const target = background ? Target.Background(key) : blank ? Target.NewThread(key) : Target.Thread(key);
    return sender.send({ key, target, whenBusy, prepare: blank });
  };
  /** The person has a prompt of their own in the box: while a turn runs, its steer or queue button takes the stop button's place. */
  const written = () => unsent({ text: text(), images: images() });
  /** Enter, or the send button: the takeover's, while the box is given to one, else the person's prompt goes. */
  const submit = async (whenBusy: SendWhenBusy = busyMode()) => {
    if (awaited() !== undefined) return;
    const item = taken();
    if (item === undefined) return runCommand() ?? sendPrompt(whenBusy);
    if (item.canSubmit?.() !== false) item.submit();
  };
  /** The prompt goes to a new thread in the background, as a link opened in a new tab, and this one stays shown. */
  const runElsewhere = async () => {
    if (awaited() === undefined && taken() === undefined) return runCommand() ?? sendPrompt(busyMode(), true);
  };
  /** The stop button's tip, with the key that stops a turn from the box (the "Stop a turn" setting). */
  const stopTip = () => `Stop · ${stopKeys(deps.config.stop)}`;
  /** What runs the prompt elsewhere: mod with Enter, or with Shift too while mod+Enter sends. */
  const elsewhereKeys = () => (deps.config.send === "mod+enter" ? "mod+shift+enter" : "mod+enter");
  /**
   * A prompt that is a command running here runs instead of going out (`commandTurn`): the box clears first, as the
   * command may go to another thread, and gets the prompt back if it fails. What runs it when the prompt is a command,
   * decided at once; undefined when it is not, so it goes out from where it was written.
   */
  const runCommand = (): Promise<void> | undefined => {
    const turn = commandTurn(text(), slots.list(PromptCommands), images().length);
    if (turn.kind === "send") return undefined;
    if (turn.kind === "refuse") {
      notify.toast({ level: "warning", message: turn.problem });
      return Promise.resolve();
    }
    const before = text();
    const key = draftKey();
    edited();
    setText("");
    fit();
    const { command } = turn;
    return (async () => {
      try {
        await command.node.run!({ path: command.path, args: command.args, text: command.text });
      } catch (error) {
        notify.report(error, `${turn.name} did not run`);
        if (draftKey() === key && text() === "") {
          setText(before);
          fit();
        }
      }
    })();
  };
  const send = plugin.action("send the prompt", (whenBusy?: SendWhenBusy) => submit(whenBusy));
  /** The stop button: the running turn stops. */
  const cancel = plugin.action("stop the running turn", () => threads.cancel());

  /** Up or Down (`recallTarget`): false when the key is the field's (it moves the cursor). */
  const recall = (direction: "older" | "newer"): boolean => {
    const target = recallTarget(
      // Read from the branch when asked: the branch may have changed since the last (checked out further back, say).
      () => sentPrompts(threads.branch()),
      { text: text(), images: images(), recalledAt: recalled()?.at, selectionStart: input?.selectionStart ?? 0, selectionEnd: input?.selectionEnd ?? 0 },
      direction,
    );
    if (target === undefined) return false;
    const { at, prompt } = target;
    batch(() => {
      setRecalled(at === undefined ? undefined : { ...prompt, at });
      load(prompt);
    });
    return true;
  };

  /** A first Escape waiting for its second (`createStopKey`): another thread showing, or the turn ending, forgets it. */
  const [stopping, setStopping] = own(false);
  const stopKey = createStopKey({
    mode: () => deps.config.stop,
    cancel: () => void threads.cancel(),
    after: (ms, fn) => plugin.after(ms, fn),
    armed: stopping,
    setArmed: setStopping,
  });
  effect(on(() => [threads.activeId(), threads.busy()] as const, stopKey.disarm, { defer: true }));
  onCleanup(stopKey.disarm);

  /** Writes what the box shows: the takeover's text, or the thread's draft. */
  const write = (next: string) => {
    const item = taken();
    if (item !== undefined) return item.setText(next);
    edited();
    setText(next);
  };
  /** Writes `next` (`write`) with the cursor at `at`, the focus in the box. */
  const writeAt = (next: string, at: number) => {
    // Together, so completion never sees the new text with the old cursor (and asks for a word nobody typed).
    batch(() => {
      write(next);
      setCursor(at);
    });
    settle(at, true);
  };
  const insert = (value: string) => {
    const start = input?.selectionStart ?? boxText().length;
    const end = input?.selectionEnd ?? start;
    writeAt(boxText().slice(0, start) + value + boxText().slice(end), start + value.length);
  };
  /** Puts a suggestion in place of the word being completed; with `complete`, Tab's, only that, never sending. */
  const pick = (suggestion: ComposerSuggestion, how: "pick" | "complete" = "pick") => {
    const word = completion.match();
    if (word === undefined) return;
    const next = applySuggestion(boxText(), word, suggestion.insert, { space: suggestion.partial !== true });
    writeAt(next.text, next.cursor);
    // A command needing nothing more goes as Enter would send it.
    if (suggestion.submit === true && how === "pick") void submit();
  };
  const addFiles = async (files: Iterable<File>) => {
    // Where focus was as the files came: they go with what is written next, unless the person has gone elsewhere since.
    const from = document.activeElement;
    const sorted = sortFiles([...files]);
    for (const message of leftOutWarnings(sorted)) notify.toast({ level: "warning", message });
    const accepted = sorted.accepted;
    if (accepted.length === 0) return;
    // One that cannot be read (gone from a network share, say) is told of; the rest attach.
    const read = await Promise.allSettled(accepted.map(readImage));
    const unread = read.filter((result) => result.status === "rejected").length;
    if (unread > 0) notify.toast({ level: "warning", message: unreadWarning(unread) });
    const attached = read.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    if (attached.length === 0) return;
    edited();
    setImages((current) => [...current, ...attached]);
    const now = document.activeElement;
    if (taken() === undefined && input?.isConnected === true && (now === from || now === null || now instanceof HTMLBodyElement)) input.focus();
  };
  const removeImage = (at: number) => {
    // The focus goes to the next one's button, or back to the box, not to the page. Each row is kept by its image, so
    // the next one's button is the same element once this one has gone.
    const next = attachments?.isConnected === true ? attachments.querySelectorAll<HTMLElement>(".attachment-remove")[at + 1] : undefined;
    edited();
    setImages((all) => all.filter((_, i) => i !== at));
    (next ?? input)?.focus();
  };

  // ⌘ is the completions' while they show, which ⌘1 … ⌘9 pick from.
  const hold = createQuickHold(() => completion.open() && completion.items().length > 0);
  const onKeyDown = (event: KeyboardEvent) => {
    hold.track(event);
    // The completion menu, while open, takes the keys that move through it, pick, and close it: a search
    // list's (`listKey`), then plain ones. Other keys with a modifier stay the app's (mod+alt+arrows switch threads, mod+enter sends).
    const list = completion.open() && !event.isComposing ? listKey(event) : undefined;
    if (list !== undefined && completion.items().length > 0) {
      event.preventDefault();
      if (!("pick" in list)) completion.move(list.move);
      else {
        const item = completion.items()[list.pick];
        if (item !== undefined) pick(item.suggestion);
      }
      return;
    }
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    if (completion.open() && plain && !event.isComposing) {
      const count = completion.items().length;
      if (event.key === "Tab" || event.key === "Enter") {
        if (count > 0) {
          event.preventDefault();
          pick(completion.items()[completion.active()]!.suggestion, event.key === "Tab" ? "complete" : "pick");
          return;
        }
        // An answer is on its way: the key waits for it rather than sending a half-typed mention.
        if (completion.loading()) {
          event.preventDefault();
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        completion.dismiss();
        return;
      }
    }
    if (!event.isComposing && taken()?.keyDown?.(event) === true) {
      event.preventDefault();
      return;
    }
    const sends = deps.config.send === "mod+enter" ? modKey(event) : !modKey(event) && !event.ctrlKey && !event.metaKey;
    if (!event.isComposing && taken() === undefined && matchesKeys(elsewhereKeys(), event)) {
      event.preventDefault();
      void runElsewhere();
    } else if (event.key === "Enter" && sends && !event.shiftKey && !event.isComposing) {
      // Alt does what `whenBusy` does not; with no turn running, Alt+Enter is left to the field.
      if (event.altKey && !threads.busy()) return;
      event.preventDefault();
      void submit(busyMode(event.altKey));
    } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && plain && !event.isComposing && taken() === undefined) {
      if (recall(event.key === "ArrowUp" ? "older" : "newer")) event.preventDefault();
    } else if (event.key === "Escape" && taken() !== undefined) {
      // While taken, Escape gives the box back to the person; the stop button still stops the turn.
      event.preventDefault();
      release();
    } else if (event.key === "Escape" && threads.busy()) {
      event.preventDefault();
      stopKey.press(event.repeat);
    }
  };

  /** A takeover's text box takes text only: images go with a prompt of the person's own. */
  const refuseFiles = () => notify.toast({ level: "warning", message: "Only text goes here now: let the box go (Escape) to attach images to a prompt." });
  // Files pasted or dropped attach, or are told why not (`addFiles`); text is the field's, pasted or dropped as it is.
  const onPaste = (event: ClipboardEvent) => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    if (taken() !== undefined) return refuseFiles();
    void addFiles(files);
  };

  const onDrop = (event: DragEvent) => {
    setDragging(false);
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    // Taken too, or the browser would open the file in place of the app.
    event.preventDefault();
    if (taken() !== undefined) return refuseFiles();
    void addFiles(files);
  };

  /**
   * The form's drags: native, as one that carries files is accepted by cancelling it. Over the form, from each
   * `dragover`; no longer once one leaves for somewhere outside it (another element, or out of the window, as Escape
   * does), or a drop or a drag's end anywhere. A leave the browser misreports is put right by the next `dragover`.
   */
  const attachForm = (form: HTMLFormElement) => {
    const over = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) {
        event.preventDefault();
        if (taken() === undefined) setDragging(true);
      }
    };
    const leave = (event: DragEvent) => {
      if (!inside(form, event.relatedTarget)) setDragging(false);
    };
    const ended = () => setDragging(false);
    form.addEventListener("dragover", over);
    form.addEventListener("dragleave", leave);
    form.addEventListener("drop", onDrop);
    const stops = [plugin.listen(window, "drop", ended), plugin.listen(window, "dragend", ended)];
    return () => {
      form.removeEventListener("dragover", over);
      form.removeEventListener("dragleave", leave);
      form.removeEventListener("drop", onDrop);
      for (const stop of stops) stop();
    };
  };

  /** The text box, once placed: it takes the focus, and its keys, text, and cursor are heard natively. */
  const attachInput = (element: HTMLTextAreaElement) => {
    input = element;
    const onInput = () => {
      const value = element.value;
      // Text and cursor together: completion asks for the word once, not for each half of the change.
      batch(() => {
        write(value);
        syncCursor();
      });
      resize();
    };
    const onFocus = () =>
      batch(() => {
        setFocused(true);
        syncCursor();
      });
    const onBlur = (event: FocusEvent) => {
      hold.track(event);
      setFocused(false);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      hold.track(event);
      syncCursor();
    };
    const listeners: readonly (readonly [string, (event: any) => void])[] = [
      ["input", onInput],
      ["focus", onFocus],
      ["blur", onBlur],
      ["keyup", onKeyUp],
      ["click", syncCursor],
      ["select", syncCursor],
      ["keydown", onKeyDown],
      ["paste", onPaste],
    ];
    for (const [type, listener] of listeners) element.addEventListener(type, listener);
    // Heard first, so the focus it takes now counts.
    deps.setFocus(() => input?.focus());
    show();
    element.focus();
    resize();
    return () => {
      for (const [type, listener] of listeners) element.removeEventListener(type, listener);
      deps.setFocus(undefined);
      if (input === element) input = undefined;
    };
  };

  const placeholder = () => {
    if (!client.connected()) return "Waiting for the host…";
    if (threads.busy()) {
      const other = formatKeys(deps.config.send === "mod+enter" ? "alt+mod+enter" : "alt+enter");
      return busyMode() === "steer" ? `Steer it, or ${other} to queue for after it` : `Queue for after it, or ${other} to steer it`;
    }
    return threads.blank() ? "Ask anything, or describe a task" : "Reply…";
  };

  return {
    text,
    images,
    dragging,
    holder,
    taken,
    release,
    take,
    boxText,
    completion,
    ghost,
    listId,
    optionId,
    queueId,
    queued,
    places,
    acceptsImages,
    busyMode,
    canSend,
    written,
    stopTip,
    elsewhereKeys,
    send,
    cancel,
    stopping,
    insert,
    pick,
    addFiles,
    removeImage,
    hold,
    placeholder,
    attachForm,
    attachInput,
    setAttachments: (element: HTMLElement | undefined) => void (attachments = element),
    setSuggestionList: (element: HTMLElement | undefined) => void (suggestionList = element),
  };
}

type ComposerState = ReturnType<typeof makeComposer>;

/** The completion menu, over the box: a listbox of each source's suggestions, and a line of what is still to come. */
const drawCompletions = (h: LiveH, c: ComposerState) => {
  const { completion } = c;
  const items = completion.items();
  const sections = completion.sections();
  const groups = completion.groups();
  const noted = groups.filter((group) => (group.error ?? group.note) !== undefined);
  return (
    h.div
      .key("completions")
      .class("completions")
      // A press anywhere in it keeps the focus, and so the cursor and the menu, in the prompt.
      .onMount(
        ref<HTMLElement>((element) => {
          c.setSuggestionList(element);
          const stop = holdFocus(element);
          return () => {
            stop();
            c.setSuggestionList(undefined);
          };
        }),
      )
      .children(
        items.length > 0
          ? // Busy while it still shows the last word's suggestions, until this one's arrive.
            h.div
              .key("list")
              .attrs({ id: c.listId, role: "listbox", "aria-label": "Suggestions", "aria-busy": String(completion.loading()) })
              .children(
                sections.map((section) =>
                  h.div
                    .key(section.group.source.id)
                    .attrs({ role: "group", "aria-label": section.group.source.label })
                    .children(
                      sections.length > 1 ? h.div.key("heading").class("menu-section").attr("aria-hidden", "true").children(section.group.source.label) : null,
                      section.items.map((item) => {
                        const active = item.index === completion.active();
                        return h.div
                          .key(item.key)
                          .class("menu-item completion")
                          .attrs({
                            id: c.optionId(item.index),
                            role: "option",
                            "aria-selected": String(active),
                            "data-active": String(active),
                            "data-quick-key": c.hold.held() ? quickKey(item.index) : undefined,
                          })
                          .on("pointermove", () => (completion.setActive(item.index), undefined))
                          .on("click", () => (c.pick(item.suggestion), undefined))
                          .children(ComposerSuggestionView(h, { suggestion: item.suggestion, active }, { key: item.key }));
                      }),
                    ),
                ),
              )
          : null,
        h.div
          .key("status")
          .class("completions-status")
          .attrs({ role: "status", "aria-live": "polite" })
          .children(
            noted.map((group) =>
              h.div
                .key(group.source.id)
                .class("completions-note", group.error !== undefined && "error")
                .children(groups.length > 1 ? `${group.source.label}: ` : "", group.error ?? group.note),
            ),
            items.length === 0 && noted.length === 0
              ? h.div
                  .key("empty")
                  .class("completions-note")
                  .children(completion.loading() ? "Searching…" : "No matches")
              : null,
          ),
      )
  );
};

/** The buttons at the bar's end: send, or while a turn runs, stop, or steer or queue a prompt of the person's own. */
const drawSendButtons = (h: LiveH, c: ComposerState, threads: ThreadsService) => {
  const taken = c.taken();
  if (taken !== undefined && !threads.busy()) {
    const label = taken.submitLabel();
    return [
      h.button
        .key("takeover-send")
        .class("send")
        .attrs({ type: "submit", "aria-label": label, "data-tip": label })
        .prop("disabled", taken.canSubmit?.() === false)
        .children(SendIcon(h)),
    ];
  }
  if (!threads.busy())
    return [
      h.button
        .key("send")
        .class("send")
        .attrs({ type: "submit", "aria-label": "Send", "data-tip": `Send (${formatKeys(c.elsewhereKeys())}: in a new thread, in the background)` })
        .prop("disabled", !c.canSend())
        .children(SendIcon(h)),
    ];
  const mode = c.busyMode();
  return [
    taken === undefined
      ? null
      : h.button
          .key("takeover-send")
          .class("send")
          .attrs({ type: "submit", "aria-label": taken.submitLabel(), "data-tip": taken.submitLabel() })
          .prop("disabled", taken.canSubmit?.() === false)
          .children(SendIcon(h)),
    c.stopping() ? h.span.key("hint").class("composer-hint").attr("role", "status").children(formatKeys("escape"), " again to stop") : null,
    c.written() && taken === undefined
      ? // With Alt, the other of steering and queueing, as with the send key. A native click: it cancels the form's submit.
        h.button
          .key("steer")
          .class("send")
          .attrs({
            type: "submit",
            "aria-label": mode === "steer" ? "Steer" : "Queue",
            "data-tip":
              mode === "steer"
                ? "Steer: joins the running turn after its current step (Alt: send after it)"
                : "Queue: sent when the running turn ends (Alt: steer it)",
          })
          .prop("disabled", !c.canSend())
          .onMount(
            ref<HTMLButtonElement>((button) => {
              const click = (event: MouseEvent) => {
                event.preventDefault();
                c.send(c.busyMode(event.altKey));
              };
              button.addEventListener("click", click);
              return () => button.removeEventListener("click", click);
            }),
          )
          .children(SendIcon(h))
      : h.button
          .key("stop")
          .class("send stop")
          .attrs({ type: "button", "aria-label": "Stop", "data-tip": c.stopTip() })
          .on("click", () => (c.cancel(), undefined))
          .children(StopIcon(h)),
  ];
};

/**
 * The composer: one instance for as long as it is drawn, whichever thread shows (a new thread's page becoming the
 * thread's keeps it). Every element beside another that comes and goes has a key, so the text box is never drawn anew.
 */
const composerView = (deps: Deps) =>
  view("Composer", (h, _props, model) => {
    const c = owned(model, "composer", () => makeComposer(deps));
    const { threads, slots } = deps;
    const { completion } = c;
    const taken = c.taken();
    const holder = c.holder();
    const queued = c.queued();
    const queueOpen = deps.queueOpen();
    const images = c.images();
    const ghost = c.ghost();
    const listed = completion.open() && completion.items().length > 0;
    return h.div.class("composer-wrap").children(
      // Each notice a bubble above the box, as the queue and a taker's banner are.
      slots.list(ComposerNotices).map((item) =>
        h.div
          .key(`notice:${item.id}`)
          .class("composer-notice")
          .children(Contained(h, { slot: ComposerNotices, item, component: item.component })),
      ),
      // Above the box, in the page's flow so it covers nothing: what is queued, which the completion menu covers while open.
      queued.length > 0
        ? h.div
            .key("queue")
            .class("composer-queue")
            .children(
              // A thin header that opens and closes the list; pressing it leaves the focus, and the cursor, in the prompt.
              h.button
                .class("queue-head")
                .attrs({
                  type: "button",
                  "aria-expanded": String(queueOpen),
                  "aria-controls": c.queueId,
                  "aria-label": `${queueOpen ? "Hide" : "Show"} ${plural(queued.length, "queued prompt")}`,
                })
                .onMount(keepFocus)
                .on("click", () => (deps.setQueueOpen(!queueOpen), undefined))
                .children(
                  LogIcon(h),
                  h.span.class("queue-title").children("Queued"),
                  h.span.class("queue-count").children(String(queued.length)),
                  ChevronDownIcon(h),
                ),
              // Closed, it stays, hidden, for the header to name.
              h.ul.attrs({ id: c.queueId, "aria-label": "Queued prompts", hidden: queueOpen ? undefined : "" }).children(
                queued.map((prompt) =>
                  ComposerQueued(
                    h,
                    {
                      prompt,
                      withdraw: () => void threads.withdraw(prompt.requestId),
                      promote: c.places().running ? () => void threads.promote(prompt.requestId) : undefined,
                    },
                    { key: prompt.requestId },
                  ),
                ),
              ),
            )
        : null,
      taken === undefined && holder !== undefined
        ? Contained(h, { slot: ComposerTakeovers, item: holder, component: holder.waiting, props: { take: c.take } })
        : null,
      // A taker's banner, in the completion menu's look and the page's flow, as the queue; the menu covers it while open.
      taken === undefined
        ? null
        : h.div
            .key("takeover")
            .class("composer-takeover")
            .children(Contained(h, { slot: ComposerTakeovers, item: taken, component: taken.banner, props: { release: c.release } })),
      h.form
        .key("form")
        .class("composer", c.dragging() && "dragging", threads.busy() && "busy", taken !== undefined && "taken")
        .on("submit", () => (c.send(), undefined))
        .onMount(ref(c.attachForm))
        .children(
          completion.open() ? drawCompletions(h, c) : null,
          images.length > 0 && taken === undefined
            ? h.div
                .key("attachments")
                .class("attachments")
                .onMount(
                  ref<HTMLElement>((element) => {
                    c.setAttachments(element);
                    return () => c.setAttachments(undefined);
                  }),
                )
                .children(
                  images.map((image, index) =>
                    h.div
                      .key(imageKey(image))
                      .class("attachment")
                      .children(
                        h.img.attrs({ src: `data:${image.mimeType};base64,${image.data}`, alt: `Image ${index + 1}` }),
                        h.button
                          .class("attachment-remove")
                          .attrs({ type: "button", "aria-label": `Remove image ${index + 1}`, "data-tip": "Remove" })
                          .on("click", () => (c.removeImage(index), undefined))
                          .children(XIcon(h)),
                      ),
                  ),
                  c.acceptsImages() ? null : h.span.key("refused").class("muted small").children("This model does not accept images."),
                )
            : null,
          h.div
            .key("input")
            .class("composer-input")
            .children(
              ghost === ""
                ? null
                : h.div
                    .key("ghost")
                    .class("composer-ghost")
                    .attr("aria-hidden", "true")
                    .children(c.boxText(), h.span.class("composer-ghost-text").children(ghost)),
              h.textarea
                .key("text")
                .attrs({
                  rows: "1",
                  placeholder: taken?.placeholder() ?? c.placeholder(),
                  "aria-label": "Message",
                  "aria-autocomplete": "list",
                  "aria-controls": listed ? c.listId : undefined,
                  "aria-activedescendant": listed ? c.optionId(completion.active()) : undefined,
                  spellcheck: "true",
                })
                // Its value is the composer's own (`show`), not a controlled prop.
                .prop("readOnly", taken?.readOnly?.() === true)
                .onMount(ref(c.attachInput)),
            ),
          h.div
            .key("bar")
            .class("composer-bar")
            .children(
              h.div.class("composer-controls").children(Each(h, { slot: ComposerControls })),
              h.div
                .class("composer-actions")
                .children(
                  taken === undefined ? Each(h, { slot: ComposerActions, props: { addFiles: c.addFiles, insert: c.insert } }) : null,
                  drawSendButtons(h, c, threads),
                ),
            ),
        ),
    );
  });

/** The default `composer.queued` part: the prompt on one line, as a menu item, and buttons to steer with it and to withdraw it. */
const QueuedRow = view<ComposerQueuedProps>("QueuedRow", (h, props) =>
  h.li.class("menu-item queued").children(
    ChatIcon(h),
    h.span.class("queued-text").children(preview(props.prompt)),
    props.promote === undefined
      ? null
      : h.button
          .class("icon-button queued-promote")
          .attrs({ type: "button", "aria-label": "Steer now", "data-tip": "Steer now: joins the running turn after its current step" })
          .on("click", () => (props.promote?.(), undefined))
          .children(SendIcon(h)),
    h.button
      .class("icon-button queued-remove")
      .attrs({ type: "button", "aria-label": "Withdraw", "data-tip": "Withdraw" })
      .on("click", () => (props.withdraw(), undefined))
      .children(XIcon(h)),
  ),
);

/** The default `composer.suggestion` part: icon, label with the matched letters marked, then the detail. */
const SuggestionRow = view<ComposerSuggestionProps>("SuggestionRow", (h, props) => {
  const { icon, label, matches, hint, detail, detailMatches } = props.suggestion;
  return [
    icon === undefined ? null : Isolated(h, { component: icon }),
    h.span.class("menu-label").children(Highlighted(h, { text: label, matches: matches ?? [] })),
    hint ? h.span.class("completion-usage").children(hint) : null,
    detail ? h.span.class("menu-hint completion-detail").children(Highlighted(h, { text: detail, matches: detailMatches ?? [] })) : null,
  ];
});

/** One of the composer's choices, in General › Composer: a row of its own, drawing the choice as it is now. */
const choiceSetting = <T extends string>(
  name: string,
  setting: {
    readonly title: string;
    readonly description: string;
    readonly label: string;
    readonly value: Accessor<T>;
    readonly options: readonly { readonly value: T; readonly label: string }[];
    readonly onChange: (value: T) => void;
  },
) =>
  view(name, (h) =>
    SettingRow(h, {
      title: setting.title,
      description: setting.description,
      children: Segmented(h, { label: setting.label, value: setting.value(), options: setting.options, onChange: setting.onChange }),
    }),
  );

/** The default composer action: pick images to attach. */
const attachImages = (plugin: WebPluginContext<unknown>) => {
  const attach = plugin.action("attach images", (addFiles: ComposerActionProps["addFiles"], files: File[]) => addFiles(files));
  return view<ComposerActionProps>("AttachImages", (h, props, model) => {
    const now = latest(model, "props", props);
    const picker = local<HTMLInputElement | undefined>(model, "picker", undefined);
    return [
      h.button
        .class("icon-button")
        .attrs({ type: "button", "data-tip": "Attach images", "aria-label": "Attach images" })
        .on("click", () => (peek(picker)?.click(), undefined))
        .children(ImageIcon(h)),
      h.input.attrs({ type: "file", accept: [...IMAGE_TYPES].join(","), multiple: "", hidden: "" }).onMount(
        ref<HTMLInputElement>((element) => {
          set(picker, element);
          const change = () => {
            attach(now().addFiles, [...(element.files ?? [])]);
            element.value = "";
          };
          element.addEventListener("change", change);
          return () => element.removeEventListener("change", change);
        }),
      ),
    ];
  });
};

/** A prompt a plugin answered instead of placing it: who, and what it did or why it refused. */
const promptAnswerNotice = (threads: ThreadsService) =>
  view("PromptAnswerNotice", (h) => {
    const answer = threads.answer();
    if (answer === undefined) return null;
    return h.div
      .class("callout composer-callout", answer.kind === "refused" && "callout-warn")
      .attrs({ role: "status", "aria-label": "Prompt answered by a plugin" })
      .children(
        h.div
          .class("callout-text")
          .children(
            h.span(
              h.code(answer.by),
              " ",
              answer.kind === "handled" ? "handled the prompt" : "refused the prompt",
              answer.message === "" ? "." : `: ${answer.message}`,
            ),
          ),
        h.button
          .class("icon-button")
          .attrs({ "aria-label": "Dismiss", "data-tip": "Dismiss" })
          .on("click", () => (threads.dismissAnswer(), undefined))
          .children(XIcon(h)),
      );
  });

/**
 * The composer's `PromptActions` item, "Edit from here": the thread goes back to before the prompt's turn
 * (`promptBases`, `Threads.checkout`), and the prompt comes back to be written again, before what is written in the
 * thread's draft. Files stay as they are. None for a steer, a prompt placed with another, or the thread's first; not
 * while a turn runs.
 */
const editFromHere = (
  plugin: WebPluginContext<unknown>,
  deps: Deps,
  bases: Accessor<ReadonlyMap<string, string>>,
  edited: (sessionId: string, cursor: number) => void,
) => {
  const { threads, drafts } = deps;
  const edit = plugin.action("edit a prompt from where it was sent", async (prompt: PromptInfo) => {
    const to = bases().get(prompt.eventId);
    const { sessionId, content } = prompt;
    if (to === undefined || threads.busy() || threads.activeId() !== sessionId || !(await threads.checkout(to))) return;
    const back = promptOf(content);
    drafts.set(sessionId, returned(back, drafts.get(sessionId)));
    edited(sessionId, back.text.length);
  });
  return view<PromptActionProps>("EditFromHere", (h, props) => {
    if (bases().get(props.prompt.eventId) === undefined) return null;
    const busy = threads.busy();
    // Not `disabled` while a turn runs: its tooltip says why it does nothing.
    return h.button
      .class("icon-button")
      .attrs({
        type: "button",
        "aria-label": "Edit from here",
        "aria-disabled": String(busy),
        "data-tip": busy
          ? "Stop the turn to edit from here"
          : "Edit from here: the thread goes back to before this prompt, which returns to the composer. Files stay as they are.",
      })
      .on("click", () => (edit(props.prompt), undefined))
      .children(UndoIcon(h));
  });
};

/** Where prompts are written: text, pasted or dropped images, completions, send and stop. Its notices, controls, completions, and footer are slots. */
export default defineWebPlugin({
  id: "threads.composer",
  styles,
  config: ComposerConfig,
  requires: { client: Client, threads: Threads, models: Models, workspace: Workspace, notify: Notify, slots: Slots, router: Router, webPlugins: WebPlugins },
  setup: (use, plugin) => {
    const [focus, setFocus] = ownSignal<(() => void) | undefined>(undefined);
    const [queueOpen, setQueueOpen] = ownSignal(true);
    const drafts = draftsOf(use.threads);
    // The plugin's, not a composer's: a send goes on, and a refused prompt comes back to its draft, while no composer shows.
    const [sends, setSends] = own(noSends);
    const [rewritten, setRewritten] = own<Rewritten>();
    const { threads, workspace, models, slots, notify } = use;
    const sender = createSender({
      drafts,
      sends,
      setSends,
      connected: use.client.connected,
      newRequestId,
      // Each plugin's choice for the turn (`TurnOptionSources`), for the thread it goes to: none for a new one.
      turn: (target) => {
        const goingTo = target._tag === "Thread" ? target.id : undefined;
        const chosen = slots.list(TurnOptionSources).flatMap((source) => {
          const value = source.value(goingTo);
          return value === undefined ? [] : [[source.id, value] as const];
        });
        return chosen.length === 0 ? models.turnOptions() : { ...models.turnOptions(), plugins: Object.fromEntries(chosen) };
      },
      // A new chat may start in its own worktree, named from the prompt: one in the background, as one sent from here would.
      prepare: (prompt) => workspace.newChatDir(prompt.text),
      place: (send, content, cwd, into) =>
        threads.send(content, {
          to: targetThread(send.target),
          turn: send.turn,
          cwd,
          requestId: send.prompt.requestId,
          whenBusy: send.whenBusy,
          background: send.target._tag === "Background",
          onThread: into,
        }),
      report: (error) => notify.report(error, "Could not create a session"),
      rewrote: (key, why) => setRewritten({ key, why }),
    });
    const deps: Deps = {
      ...use,
      config: plugin.config,
      plugin,
      drafts,
      sender,
      setFocus: (next) => setFocus(() => next),
      queueOpen,
      setQueueOpen,
      rewritten,
    };
    // A blank thread whose first prompt is on its way stays: leaving it does not delete it, nor does the host's sweep.
    use.slots.add(ThreadHolds, { id: "composer.sending", holds: sender.holds });
    // An unsent prompt a reload would lose (its images, a send that did not get through), in any thread, or one still
    // going out: closing or reloading the tab asks first. Drafts' text comes back (`Threads.drafts`), so it does not ask.
    // Each as it is now: `drafts` tells of a change in one a moment after it.
    plugin.onCleanup(
      use.router.block(
        (transition) =>
          transition.action !== "unload" ||
          (untrack(sends).size === 0 && ![...use.threads.drafts().keys()].some((key) => lostOnReload(key, use.threads.draft(key) ?? { text: "", images: [] }))),
        { label: "composer: an unsent prompt a reload would lose asks before the tab closes" },
      ),
    );
    use.slots.add(ComposerRegion, { id: "composer", phase: "default", component: composerView(deps) });
    use.slots.add(ComposerNotices, { id: "composer.answer", order: 50, component: promptAnswerNotice(use.threads) });
    use.slots.add(ComposerActions, { id: "composer.attach", order: 100, component: attachImages(plugin) });
    // Under each prompt in the transcript, first: it owns the box the prompt comes back to.
    const bases = memo(() => promptBases(use.threads.branch()));
    use.slots.add(PromptActions, {
      id: "composer.edit",
      order: 10,
      component: editFromHere(plugin, deps, bases, (sessionId, cursor) => setRewritten({ key: sessionId, why: "edited", cursor })),
    });
    use.slots.add(ComposerQueuedPart, { id: "composer.queued", phase: "default", component: QueuedRow });
    use.slots.add(ComposerSuggestionPart, { id: "composer.suggestion", phase: "default", component: SuggestionRow });
    // How it sends and stops, in General: its own config, written as the Plugins page would.
    const option = <K extends keyof ComposerConfigType>(key: K) => {
      const setting = configSetting<ComposerConfigType[K]>(use.webPlugins, use.notify, plugin.id, key);
      return { value: () => setting.value() ?? plugin.config[key], set: setting.set };
    };
    const send = option("send");
    const whenBusy = option("whenBusy");
    const stop = option("stop");
    // Made once, so each row stays drawn while the group is asked again.
    const entries = [
      {
        text: "Composer: send a message with Enter or Mod+Enter; the other one, or Shift+Enter, starts a new line; Mod+Enter (Mod+Shift+Enter while it sends) runs it in a new thread in the background",
        view: choiceSetting("ComposerSendSetting", {
          title: "Send a message",
          description: `The other one starts a new line, as does Shift+Enter. ${formatKeys("mod+enter")}, or ${formatKeys("mod+shift+enter")} while it sends, runs it in a new thread in the background.`,
          label: "Send a message with",
          value: send.value,
          options: [
            { value: "enter", label: formatKeys("enter") },
            { value: "mod+enter", label: formatKeys("mod+enter") },
          ],
          onChange: send.set,
        }),
      },
      {
        text: "Composer: while a turn runs, sending steers it or queues the message for after it; Alt does the other",
        view: choiceSetting("ComposerWhenBusySetting", {
          title: "While a turn runs",
          description: "Steer: join it after its current step. Queue: send after the turn ends. Alt with the send key does the other.",
          label: "Sending while a turn runs",
          value: whenBusy.value,
          options: [
            { value: "steer", label: "Steer" },
            { value: "queue", label: "Queue" },
          ],
          onChange: whenBusy.set,
        }),
      },
      {
        text: "Composer: stop a running turn with Escape twice, or once",
        view: choiceSetting("ComposerStopSetting", {
          title: "Stop a turn",
          description: "In the prompt, while a turn runs. Twice: a second Escape within a second, so one meant for a menu cannot stop it.",
          label: "Stop a turn with",
          value: stop.value,
          options: [
            { value: "escape-twice", label: stopKeys("escape-twice") },
            { value: "escape", label: stopKeys("escape") },
          ],
          onChange: stop.set,
        }),
      },
    ];
    use.slots.add(SettingsGroups, {
      id: "composer.send",
      order: 20,
      section: SectionIds.general,
      title: "Composer",
      entries: () => entries,
    });
    use.slots.add(Actions, {
      id: ThreadsActionIds.focusComposer,
      order: 3,
      title: "Focus prompt",
      category: "Thread",
      icon: iconView("chat"),
      keys: "/",
      when: () => focus() !== undefined,
      run: () => focus()?.(),
    });
  },
});
