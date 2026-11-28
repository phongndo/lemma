// The todo plugin's web half: how its calls show, and a Todos view of the thread (see README.md).
// It needs no build step; package.json's `lemma` manifest names it beside the host half, todo.ts.
export default ({ defineWebPlugin, view, reactive: { memo }, contracts: { Slots, Threads, ToolViews, Views, iconView, latestDetails } }) => {
  /** The list on a branch, as the host half reads it: the `details` of the last successful `todo` call. */
  const todosOf = (branch) => {
    const todos = latestDetails(branch, "todo")?.todos;
    return Array.isArray(todos) ? todos : [];
  };

  const styles = `
    .todo-view { flex: 1; min-height: 0; overflow: auto; padding: 32px 24px; }
    .todo-view ul { max-width: var(--content); margin: 0 auto; list-style: none; padding: 0; }
    .todo-view li { display: flex; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--border); }
    .todo-view .done { color: var(--text-3); text-decoration: line-through; }
  `;

  return defineWebPlugin({
    id: "todo",
    api: 6,
    uses: ["lemma/threads@3"],
    styles,
    requires: { slots: Slots, threads: Threads },
    setup: ({ slots, threads }) => {
      // A call's line: what it did, by the item's text or id.
      slots.add(ToolViews, {
        id: "todo",
        icon: "check",
        // While a call's arguments stream in, a field may not be there yet.
        summary: (args) => ({
          primary: args?.action === "add" ? args.text : args?.action === "done" ? (args.id === undefined ? "done" : `#${args.id} done`) : "list",
        }),
        streaming: "text",
        action: ["updated", "todo list", "todo lists"],
      });
      const todos = memo(() => todosOf(threads.branch()));
      slots.add(Views, {
        id: "todo",
        order: 30,
        title: "Todos",
        icon: iconView("check"),
        component: view("TodoView", (h) =>
          h.div.class("todo-view").children(
            todos().length > 0
              ? h.ul(
                  todos().map((todo) =>
                    h.li
                      .key(String(todo.id))
                      .class(todo.done ? "done" : "")
                      .children(h.span.class("muted").children(`#${todo.id}`), ` ${todo.text}`),
                  ),
                )
              : h.p.class("muted").children("No todos in this thread."),
          ),
        ),
      });
    },
  });
};
