// glossary.web.js
export default ({ defineWebPlugin, view, reactive: { memo }, contracts: { Slots, Threads, ToolViews, Views, iconView, latestDetails } }) =>
  defineWebPlugin({
    id: "glossary",
    api: 6,
    uses: ["lemma/threads@3"],
    styles: `
      .glossary-view { flex: 1; min-height: 0; overflow: auto; padding: 32px 24px; }
      .glossary-view dl { max-width: var(--content); margin: 0 auto; }
      .glossary-view dt { font-weight: 600; margin-top: 12px; }
      .glossary-view dd { margin: 2px 0 0; color: var(--text-2); }
    `,
    requires: { slots: Slots, threads: Threads },
    setup: ({ slots, threads }) => {
      // A call's line in the chat: the term it recorded.
      slots.add(ToolViews, { id: "glossary", icon: "brain", summary: (args) => ({ primary: args?.term }) });
      // The open thread's terms, as the host half reads them: the last call's.
      const terms = memo(() => Object.entries(latestDetails(threads.branch(), "glossary")?.terms ?? {}));
      slots.add(Views, {
        id: "glossary",
        order: 40,
        title: "Glossary",
        icon: iconView("brain"),
        component: view("GlossaryView", (h) =>
          h.div
            .class("glossary-view")
            .children(
              terms().length > 0
                ? h.dl(terms().flatMap(([term, meaning]) => [h.dt.key(`t-${term}`).children(term), h.dd.key(`m-${term}`).children(meaning)]))
                : h.p.class("muted").children("No terms in this thread yet."),
            ),
        ),
      });
    },
  });
