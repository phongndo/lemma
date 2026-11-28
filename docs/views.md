# Writing views

The web app draws with [Effect UI](https://github.com/Effect-TS/ui)
(`@effect/ui`, `@effect/ui/html`). Its state is the page's atoms: Effect's
`effect/reactivity`, held in one registry that every plugin shares through
`@lemma/web/reactive`. This page says how a web plugin draws, keeps state,
and meets other plugins. [Writing plugins](plugins.md) says what a plugin is;
[the web app's AGENTS.md](../apps/web/AGENTS.md) says where its code goes.

## State

State is atoms, read as accessors. `@lemma/web/reactive` (also exported from
`@lemma/web`) has the pieces Solid had, under these names:

| Solid                      | `@lemma/web/reactive`            |
| -------------------------- | -------------------------------- |
| `createSignal`             | `signal` (`[get, set]`), `state` |
| `createMemo`               | `memo` (an accessor), `computed` |
| `createEffect`             | `effect`                         |
| `on`                       | `on`, `watch`                    |
| `createRoot`               | `root`                           |
| `onCleanup`                | `onCleanup`                      |
| `onMount`                  | `onMount`                        |
| `untrack`                  | `untrack`, `peek`                |
| `batch`                    | `batch`                          |
| `getOwner`, `runWithOwner` | `currentOwner`, `runWithOwner`   |

A contract hands out what changes as an `Accessor<T>`, a function. A function
that reads other accessors, or atoms with `get`, is one too. Calling it inside
a view, a `memo`, a `computed`, or an `effect` tracks it; calling it in an
event handler or a timer is a plain read.

What a plugin's `setup` makes lives until the plugin stops. An `effect` or a
`memo` that throws is the plugin's fault, never its reader's.

## Views

A view is a function of `h`, Effect UI's element builder, and returns what it
draws:

```ts
import { view } from "@lemma/web";

const Greeting = view<{ readonly name: string }>("Greeting", (h, props) => h.p.class("greeting").children(`Hello ${props.name}, `, h.strong(status())));

// Drawn from another view:
Greeting(h, { props: { name: "Ada" } });
```

`view(name, render)` makes a component that draws again when an accessor or
atom it read changes, or when its props do. Most of a plugin's components are
one. A `view` may return several nodes, or nothing: they go into its parent's
children as they are, with no element of their own, so a stylesheet's child
selectors (`>`, `:last-child`) see them as the parent's. A view that draws
nothing leaves an empty text, which `:empty` passes over.

JSX maps onto the builder as follows:

| JSX                                           | Effect UI                                                              |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| `<div class="a">…</div>`                      | `h.div.class("a").children(…)`, or `h.div(…)`                          |
| `classList={{ on: cond }}`                    | `.class("base", cond && "on")`                                         |
| `attr={value}`                                | `.attr("attr", value)`, `.attrs({ … })` (strings; `undefined` removes) |
| a text field's `value`                        | `.prop(textValue, fieldText(v))` (below)                               |
| `checked`, a select's `value`                 | `.prop("checked", v)`: controlled, held against the DOM                |
| `style={{ "--x": 1, color }}`                 | `.style({ "--x": "1", color })` (camelCase properties)                 |
| `onClick={() => run()}`                       | `.on("click", () => (run(), undefined))`                               |
| `onInput={(e) => set(e.currentTarget.value)}` | `.on("input", ({ value }) => (set(value), undefined))`                 |
| `<Show when={x} fallback={y}>`                | `x ? … : y`                                                            |
| `<For each={list}>`                           | `list.map((item) => h.li.key(item.id).children(…))`                    |
| `<Switch>`/`<Match>`                          | `if` / `switch`                                                        |
| `innerHTML={html}`                            | `.prop("innerHTML", html)` (sanitized first)                           |
| `ref={(el) => …}`, `onMount`                  | `.onMount(ref((el) => { …; return cleanup }))`                         |
| `<Portal>`                                    | `Portal(h, (h) => …)`                                                  |
| `<Dynamic component={c}>`                     | `Contained`, `Isolated` (below)                                        |
| `JSX.Element`                                 | `Content`                                                              |

A handler is a function that returns `undefined`. Its payload is data, not
the DOM event: `value`, `checked`, `key`, and the like. A handler that needs
the event itself (to call `preventDefault` on some keys, or to read
`relatedTarget`) is a native listener on the element, attached with `ref`.
A listener on the document or the window goes through the plugin's
`plugin.listen`.

A view draws in a later task than the change it follows. Code that moves
focus or scrolls in what a change draws waits for it with `afterDraw(() => …)`.

A text field shows its text through `textValue`. Effect UI writes a `value`
it is given back after every event, and a view draws a keystroke's new text a
few tasks later, so fast typing would be written over. `textValue` never
writes back what the field itself just reported, and writes any other text (a
clear after sending).

`ref`'s function runs once, when the element is placed, and what it returns
runs when the element goes. A listener it attaches reads the current draw's
props through `latest(model, name, props)`, since later draws do not run it
again.

### A component's own state

State an instance keeps for itself (open or closed, a draft, a hover) is
`local(model, name, initial)`: an atom of that instance's, made on its first
draw and gone when it unmounts. `model` is the view's third argument.

```ts
const Row = view<{ readonly title: string }>("Row", (h, props, model) => {
  const open = local(model, "open", false);
  return h.div(
    h.button
      .attr("aria-expanded", String(get(open)))
      .on("click", () => (set(open, (o) => !o), undefined))
      .children(props.title),
    get(open) ? h.p("details") : null,
  );
});
```

What Solid ran once in a component's body (an `effect`, a `memo`, a clock
from `createNow`) is `owned(model, name, () => …)`: made on the first draw, as
the instance's own, so it ends when the instance unmounts.
`onUnmount(model, name, cleanup)` is a component's `onCleanup`. A view that
draws nothing returns `null`.

A component may use Effect UI's own Model, messages, `update`, Commands, and
Subscriptions instead (`Html.component`). It spreads `live` in to follow
atoms too; `@lemma/web`'s `live.ts` shows how.

### Lists and keys

A list's elements take a `key` when they can move (`h.li.key(id)`). A
component drawn more than once in one view takes a `key` of its own:
`Row(h, { key: row.id, props })`. Parts and slot items drawn with the helpers
below number repeated draws themselves.

## Meeting other plugins

- **Parts.** A contract's part view draws whatever provides the part:
  `Icon(h, { name: "plus" })`, `Dialog(h, { title, onClose, children })`. What
  JSX handed a part as an element is `Content` in its props, written with the
  caller's `h`. A render prop takes the provider's `h` first:
  `Popover(h, { label, trigger, children: (h, close) => … })`.
- **Slots.** `Each(h, { slot, props })` draws every item of a list slot,
  `First(h, { slot, props })` a region's first, and `Contained(h, { slot, item,
  component })` one of an item's components. Each item is drawn as the
  plugin's that added it: a throw while drawing is that plugin's fault, and
  the slot shows its next item. A component handed over as data, such as a
  completion's icon, draws with `Isolated`.
- **Components in contracts** are `SlotComponent`: what `view` (or
  `Html.component`) makes. `iconView("trash")` from `@lemma/look` is an icon
  as one.
- **The plugin's handle.** A component a plugin makes in its `setup` keeps
  `plugin` (`action`, `listen`, `after`). A component in a file of its own
  takes it as a factory's argument: `makeRow(plugin)`. There is no
  `usePlugin`: Effect UI draws a component apart from whoever drew it.

Content handed to another component uses function handlers. A Message
constructor in it (`Message.Clicked()`) is sent to whichever component draws
the content, which does not know it.

## Actions

A view can issue what it does as an Effect UI Command, which Story and Scene
tests check as data, with no provider:

```ts
import { action, perform, provide, run, view } from "@lemma/web";

// Declared once, by name and Schema: in the plugin, or in a contract.
const Remove = action("notes/Remove", { args: { id: Schema.String } });

// Issued with `run`.
const Row = view<{ id: string }>("NoteRow", (h, props) => h.li(props.id, h.button.on("click", run(Remove.make({ id: props.id }))).children("Remove")));

// Performed, in setup, with the plugin's own action, at the component it mounts.
const List = provide(
  view("Notes", (h) => h.ul(...notes.ids().map((id) => Row(h, { key: id, props: { id } })))),
  perform(
    Remove,
    plugin.action("remove a note", ({ id }) => notes.remove(id)),
  ),
);
```

- `perform` takes the plugin's `plugin.action(name, fn)`: its failure is the
  plugin's fault, named, and the view that issued it stays.
- Everything under the component that `provide` wraps can issue the action,
  slot items other plugins draw there included, and content in a `Portal`.
- A slot item provides on its own component: `slots.add(ErrorActions, {
  component: provide(view, perform(…)) })`.
- A test settles what a view issued with `resolve`
  (`@lemma/web`'s `tests/data.test.ts`, the providers' `tests/error-action.test.ts`).

A view reads a plugin's state through the accessors its contract hands out.
Effect UI's queries, served from those accessors, were measured and left
out as no faster: a streamed step drew at the same pace through one, and a
keyed read that spared every row's draw took the same time an event, since
a view that draws the same again patches nothing.

## Views loaded on demand

What the first paint does not show (a settings page, a dialog) can load
apart from the page's first script:

```ts
// In setup: the module loads when a settings page first draws one of its views.
const views = lazyViews(() => import("./views.ts"));
const Preview = views("Preview");
```

Nothing else may import that module statically, or the bundler keeps it in
the first script; `import type` is fine. Until it loads, a slot draws its
fallback (nothing). A load that fails is the plugin's fault, and the next
draw loads again. The appearance page does this (`domains/look/appearance-page`).
A library a view attaches to the DOM itself, such as drag and drop, loads
the same way with `import()`: the sidebar's `sortable.ts` queues what is
attached until it lands.

## Drawing into DOM of a plugin's own

A view that builds DOM itself (code blocks, a chart) still draws parts into
it with `island(component, props, element)`, which it disposes when the
element goes.

## Testing

A test that draws starts with `// @vitest-environment happy-dom` and mounts
with Effect UI's `BrowserHost.mount`. `@lemma/web`'s `tests/live.test.ts` and
`tests/draw.test.ts` show the harness.
