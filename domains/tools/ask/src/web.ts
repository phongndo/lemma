import { Actions } from "@lemma/actions";
import { ComposerTakeovers, Threads, ThreadsActionIds, ThreadWaits, ToolViews } from "@lemma/threads";
import { ChatIcon, ChevronDownIcon, XIcon } from "@lemma/look";
import { Client, Notify, Slots, batch, currentOwner, defineWebPlugin, memo, root, runWithOwner, ownSignal, untrack, view } from "@lemma/web";
import { dropped, forgotten, makeAsking } from "./asking.ts";
import type { Asking } from "./asking.ts";
import { QuestionCard } from "./card.ts";
import { AskChannels } from "./channels.ts";
import type { OpenQuestions } from "./channels.ts";
import { askView } from "./view.ts";
import styles from "./ask.css?inline";

/**
 * A call's questions as the person answers them: by session, id, and the questions, so a call asked again after a
 * restart finds what was written, and another call reusing an id (a provider that sends none) does not.
 */
const askingKey = (entry: OpenQuestions) => JSON.stringify([entry.sessionId, entry.toolCallId, entry.questions]);

/**
 * The web half of `tools.ask`: the open thread's questions, inside the composer, whose text box takes the person's own
 * answers (`ComposerTakeovers`), and how `ask_user` calls show in the chat. Following `ask.open` is what tells the host
 * a client can answer. It runs while the tool does.
 */
export default defineWebPlugin({
  id: "tools.ask",
  styles,
  requires: { slots: Slots, client: Client, threads: Threads, notify: Notify },
  setup: ({ slots, client, threads, notify }, plugin) => {
    const focusComposer = () => slots.get(Actions, ThreadsActionIds.focusComposer)?.run();

    /** Each call's answers as written, in a root of its own: they go when the call leaves the list, or the plugin stops. */
    const askings = new Map<string, { readonly asking: Asking; readonly dispose: () => void }>();
    const owner = currentOwner();
    plugin.onCleanup(() => {
      for (const { dispose } of askings.values()) dispose();
      askings.clear();
    });
    const askingOf = (entry: OpenQuestions) => {
      const key = askingKey(entry);
      const known = askings.get(key);
      if (known !== undefined) return known.asking;
      const made = untrack(() =>
        runWithOwner(owner, () =>
          root((dispose) => ({
            dispose,
            asking: makeAsking(entry, {
              submit: async (answers) => {
                try {
                  await client.channel.call(AskChannels.answer, { sessionId: entry.sessionId, toolCallId: entry.toolCallId, answers });
                } catch (error) {
                  notify.report(error, "Could not send your answers");
                  throw error;
                }
                focusComposer();
              },
            }),
          })),
        ),
      );
      askings.set(key, made);
      return made.asking;
    };

    const [open, setOpen] = ownSignal<readonly OpenQuestions[]>([]);
    /** A list has come: the questions asked before the page loaded are in `open`. */
    const [heard, setHeard] = ownSignal(false);
    /** When each call was last in a list, kept while it is listed or its answers are (`forgotten`). */
    const seen = new Map<string, number>();
    /** The next list is the first since the stream opened again (`dropped`). */
    let fresh = true;
    const listed = (list: readonly OpenQuestions[]) => {
      const now = Date.now();
      const keys = new Set(list.map(askingKey));
      for (const key of keys) seen.set(key, now);
      for (const key of dropped(askings.keys(), keys, seen, fresh, now)) {
        askings.get(key)?.dispose();
        askings.delete(key);
      }
      for (const key of forgotten(seen.keys(), keys, askings)) seen.delete(key);
      fresh = false;
      // Together, so a reader never sees it heard without the questions asked before the page.
      batch(() => {
        setOpen(list);
        setHeard(true);
      });
    };
    plugin.onCleanup(
      client.follow(AskChannels.open, undefined, listed, () => {
        fresh = true;
      }),
    );

    // Every thread with a question open waits on the person: the sidebar says so.
    const asked = memo(() => new Set(open().map((entry) => entry.sessionId)));
    slots.add(ThreadWaits, { id: "tools.ask", waiting: (sessionId) => (asked().has(sessionId) ? "Needs input" : undefined), loaded: heard });

    // The open thread's call, kept while it stays open: a list sent anew (another thread's question came or went) keeps it.
    const currentKey = memo(() => {
      const entry = open().find((candidate) => candidate.sessionId === threads.activeId());
      return entry === undefined ? undefined : askingKey(entry);
    });
    const asking = memo(() => {
      const key = currentKey();
      const entry = key === undefined ? undefined : untrack(open).find((candidate) => askingKey(candidate) === key);
      return entry === undefined ? undefined : askingOf(entry);
    });

    slots.add(ComposerTakeovers, {
      id: "tools.ask",
      sessionId: () => asking()?.open.sessionId,
      key: () => currentKey() ?? "",
      banner: view<{ readonly release: () => void }>("AskBanner", (h, props) => {
        const current = asking();
        return current === undefined
          ? null
          : QuestionCard(h, { key: askingKey(current.open), props: { asking: current, release: props.release, focusComposer } });
      }),
      // The person keeps the box: they let the questions go, or have a prompt of their own unsent. What they send answers.
      waiting: view<{ readonly take: () => void }>("AskWaiting", (h, props) => {
        const current = asking();
        if (current === undefined) return null;
        const count = current.open.questions.length;
        return h.div
          .class("ask-hidden")
          .attr("role", "status")
          .children(
            ChatIcon(h),
            h.span(
              count > 1 ? `The agent is waiting on ${count} questions` : "The agent is waiting on a question",
              h.span.class("muted").children(" · a message you send answers it as a reply"),
            ),
            h.span.class("spacer"),
            h.button
              .class("icon-button ask-head-button ask-show")
              .attrs({ type: "button", "aria-label": "Show the questions", "data-tip": "Show the questions" })
              .on("click", () => (props.take(), undefined))
              .children(ChevronDownIcon(h)),
            h.button
              .class("icon-button ask-head-button")
              .attrs({ type: "button", "aria-label": "Dismiss the questions", "data-tip": "Dismiss: answer none, leave them all to the agent" })
              .prop("disabled", current.closed())
              .on("click", () => (current.dismiss(), undefined))
              .children(XIcon(h)),
          );
      }),
      text: () => {
        const current = asking();
        return current?.question() === undefined ? "" : current.draft().text;
      },
      setText: (text) => asking()?.setText(text),
      keyDown: (event) => !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && asking()?.boxKey(event.key) === true,
      placeholder: () => asking()?.placeholder() ?? "",
      readOnly: () => asking()?.question() === undefined,
      submit: () => asking()?.next(),
      submitLabel: () => asking()?.submitLabel() ?? "Submit",
      canSubmit: () => asking()?.canSubmit() === true,
    });
    slots.add(ToolViews, { id: "ask_user", ...askView });
  },
});
