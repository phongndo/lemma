# frame

The page's frame: its regions, layers, docks, dialogs, and what shows in them before any view. Its contract is [`@lemma/frame`](contract/src/index.ts).

| Plugin                            | Halves | What it does                                                                                                                                                       |
| --------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`frame.shell`](shell/)           | web    | The top bar, sidebar, and main regions, layers over them, and docks under them. Pinned: replace it, never turn it off                                              |
| [`frame.pages`](pages/)           | web    | The page the address names, in the main region; Go back and Go forward, on ⌘[ and ⌘] (Alt+← and Alt+→ off macOS) in the desktop app (a browser keeps them). Pinned |
| [`frame.sidebar`](sidebar/)       | web    | Every thread down the side, each a card: drafts on top, pinned and active in an order dragged into, archived below                                                 |
| [`frame.dialogs`](dialogs/)       | web    | Which dialog is open, and what it is about: provides `Dialogs`                                                                                                     |
| [`frame.questions`](questions/)   | web    | The host's questions, the oldest first, and the threads they wait in (`ThreadWaits`: `Needs approval`, or `Needs input` for a value)                               |
| [`frame.toasts`](toasts/)         | web    | The `Notify` messages, in a corner                                                                                                                                 |
| [`frame.tooltips`](tooltips/)     | web    | Tooltips for elements marked `data-tip`                                                                                                                            |
| [`frame.connection`](connection/) | web    | How the connection to the host is doing                                                                                                                            |
| [`frame.reload`](reload/)         | web    | Loads what changed without leaving the app                                                                                                                         |

## Extending it

What the contract offers in each of the [five shapes](../../docs/plugins.md#the-five-shapes):

| Shape     | What the contract offers                                                    |
| --------- | --------------------------------------------------------------------------- |
| Add       | `Layers` (what covers the page), `Docks`, `SidebarActions`, `SidebarFooter` |
| Intercept | `MainRegion` and `SidebarRegion`: the first item draws the region           |
| Observe   | `Layout`'s signals                                                          |
| Call      | `Dialogs`, `Layout`, `holdModal`                                            |
| Serve     | `Dialogs`, `Layout`: a plugin providing one replaces the frame's            |

## Menus

A menu about one thing (a thread, a project) lists a slot of `MenuAction`s.

- List the items that apply with `menuActions(slots, slot, subject)`, and draw them with `ActionMenu`.
- An item whose `when`, `label`, `confirm`, or `run` throws is the fault of the plugin that added it (`slots.fail`). It leaves its slot, and the menu shows the rest. A promise `run` returns that rejects is the same.

Any view that calls another plugin's slot item does the same, through the helpers the menus use:

- `itemsWhere(slots, slot, holds)` lists the items for which `holds` is true. Use it where `holds` calls the items' `when`.
- `runItem(slots, slot, item, run)` runs an item for the person: what `run` throws, or what its promise rejects with, is the item's fault.
- `failItem(slots, slot, item, error)` reports any other throw, after the draw under way.

## Dialogs

One dialog shows at a time. Its state is `Closed`, or `Open` with the dialog's id, its subject, and the opening's `seq` (`DialogState`).

- Open a dialog with what it is about: `dialogs.open(id, { subject, holds })`. The subject is fixed when the person acts, so keep it in the opening, not in a signal of your own.
- Give `holds` when the subject can go while the dialog shows. It is read as it changes, and the dialog closes when it turns false. A thread's delete dialog holds while the thread is listed, so it never stays open with nothing shown, holding back the keys.
- Draw the dialog from `dialogOpen(dialogs.state(), id)`, keyed by its `seq`. Each `open` is a new opening, even of the dialog that shows, so opening it again draws it afresh.
- Close your own opening with `dialogs.close(seq)`. A dialog opened since stays.
- `current()` and `open(id)` with no subject still work, as before.

While a dialog is open, the keymap holds back every key but a `global` action's. So does any modal that shows:

- A dialog drawn with the `Dialog` part (`@lemma/look`) holds back the keys while it shows, whether or not `Dialogs` opened it. So does the `SearchList` part.
- A modal of a plugin's own markup calls `holdModal()` as it shows, and the release it returns as it goes. `modalShown()` says whether one shows.

`createDialogs()` makes the service over one state, for a plugin serving `Dialogs` and for tests. The moves between the cases are `dialogMoved`, a pure function.
