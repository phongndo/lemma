# threads.transcript

Shows the open thread as a conversation: each prompt, the answers as markdown,
thoughts and tool calls as lines that open to what they hold, a divider where
the context was compacted, and under each finished turn its model, tokens,
cost, and time. It adds:

- the `transcript` view to `Views`, at order -10, first, with the composer under
  it;
- the defaults of the chat's parts, in the phase `default`: `ChatUserPart`,
  `ChatThinkingPart`, `ChatToolPart`, `ChatWorkPart`, `ChatWorkGroupPart`,
  `ChatWorkingPart`, and `ChatTurnFooterPart`
  ([`@lemma/threads`](../contract/src/parts.ts));
- `chat.copy-prompt` and `chat.prompt-link` to `PromptActions`, under a prompt;
- its settings to Settings › General › Conversation (`SettingsGroups`).

A tool's calls show as its `ToolViews` item says. It reads `Threads.branch`,
`Threads.live`, and `Threads.queue`, the first two through the contract's
projections (`createProjector`, `foldTurn`, `foldRunning`, `draftEntries`,
`queuePlaces`), which another view can share.

| Config        | Default | What it does                                                                                                                                                        |
| ------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `expandTools` | `false` | Opens every tool call, and every run of calls in folded work, to its arguments and output, instead of one line                                                      |
| `foldWork`    | `true`  | Folds a turn's thinking, tool calls, and failed attempts into one line above its answer, and one more after each steer or compaction, the running turn's as it goes |
| `promptRail`  | `true`  | A tick per prompt along the chat's left edge, with two prompts or more and a mouse or trackpad: pointing previews one, clicking goes there                          |

## Behavior

- **Following the output.** The view keeps to the newest output while the
  reader is at the bottom, and stops once they scroll up (`createStickToBottom`
  in `@lemma/web/scroll`).
- **Long threads.** A thread of more than 16 turns draws the turns within half
  a view's height (400px at least) of what shows, the turn holding the focus,
  and the turns a selection spans. The rest stand in as space of their size
  (`.transcript-space`), so the scrollbar spans the whole thread. A turn's size
  is measured when it is drawn and kept for the 16 threads visited latest;
  until then it is estimated from the thread's other finished turns. The
  running turn is left out of the estimate, so the space of the turns not drawn
  stays put while it streams. The browser's scroll anchoring keeps what shows in place as turns above it are drawn or
  measured; the spaces opt out of it (`overflow-anchor: none`). The window's
  math is `turn-window.ts`; the chat view's half is `windowing.ts`.
- **Places.** Leaving a thread keeps its place in the history entry as a turn
  and how far into it. Going back puts the view there again, drawing that turn
  first.
- **Find.** `thread.find` (mod+F, in `Actions`) searches what the chat shows,
  not what a closed thought or tool call holds. In a long thread, a turn not
  drawn is searched in its prompts and the answers it shows, and is drawn when
  a match in it is gone to. The browser's own find (mod+F once `thread.find`
  is unbound) sees only the turns drawn.
- **Open and closed.** What the reader opens or closes (a thought, a call, a
  fold) stays so while the plugin runs, for the 50 threads visited latest,
  through a turn being left out and drawn again.
- **The prompt rail** has a tick for every prompt, drawn or not. Going to a
  turn not drawn draws it, then puts it at the top of the view. The ticks are
  drawn again only when the prompts change. Scrolling and pointing restyle
  only the few ticks they change, however long the thread.
- **Steers** show at the end of the running turn, where they will join
  (`queuePlaces`' `joining`), and can be withdrawn until the turn takes them.
  The work after a steer folds on its own, so a steer stays where it showed.
- **Prompt links** end `#prompt-<event id>`. Opened, the chat shows that prompt
  at its top, drawing its turn first in a long thread. It goes there once each
  time the address is opened, not again as the log reloads (a reconnect). A
  place kept with the history entry wins over the link, so back to the address
  returns where the reader was.
- **Stopped turns.** Calls the stop cut short show "stopped", not "failed"
  (`ToolResultView.stopped`), and are not counted as failed. A turn's section
  says how it ended (`data-end`), for a stylesheet.
- **Tool results.** A call with no result once its turn has ended shows "no
  result". The default body reads the `details` the bundled tools write: a
  unified diff in `diff` or `patch`, `exitCode` (shown when not 0),
  `truncated`, and `fullOutputPath`. Output shows its first 14 lines until asked
  for more.
- **Displays.** A `ToolViews` item's `display` (a page `html_render` drew)
  shows below the fold holding its call, open or closed. It is drawn once per
  call, so it does not reload as the turn goes on.
- **Runs of calls** in folded work are one `ChatWorkGroupPart` line, named from
  each tool's `ToolViews` `action`.
- **Errors.** A model error whose message holds a JSON body shows the
  description it holds (`error_description`, `message`, `detail`, or
  `description`) instead of the JSON.
