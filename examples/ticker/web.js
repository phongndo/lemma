// The ticker plugin's web half: its prices, live, at /ticker in the web app (see README.md).
// It needs no build step; package.json's `lemma` manifest names it beside the host half, ticker.ts.
export default ({ defineWebPlugin, defineRoute, view, local, ref, reactive: { get, set }, contracts: { Actions, Client, Pages, Router, Slots } }) => {
  const TickerRoute = defineRoute("ticker", { path: "/ticker" });

  const styles = `
    .ticker { flex: 1; min-height: 0; overflow: auto; padding: 32px 24px; }
    .ticker-body { max-width: var(--content); margin: 0 auto; }
    .ticker h1 { font-size: calc(20px * var(--text-scale)); font-weight: 600; letter-spacing: -0.015em; margin-bottom: 4px; }
    .ticker table { width: 100%; margin-top: 16px; border-collapse: collapse; font-variant-numeric: tabular-nums; }
    .ticker th, .ticker td { padding: 8px 12px; border-bottom: 1px solid var(--border); text-align: right; }
    .ticker th { font-weight: 500; color: var(--text-2); }
    .ticker th:first-child, .ticker td:first-child { text-align: left; }
    .ticker .up { color: var(--ok); }
    .ticker .down { color: var(--err); }
  `;

  return defineWebPlugin({
    id: "ticker",
    api: 6,
    uses: ["lemma/actions@2"],
    routes: [TickerRoute],
    styles,
    requires: { slots: Slots, client: Client, router: Router },
    setup: ({ slots, client, router }, plugin) => {
      /**
       * Streams the prices while it shows. `follow` keeps the stream open: again on every reconnect, at once when its
       * plugin restarts, and when the channel comes back after its plugin was off.
       */
      const TickerPage = view("TickerPage", (h, _props, model) => {
        const quotes = local(model, "quotes", []);
        const problem = local(model, "problem", undefined);
        const follow = () =>
          client.follow(
            "ticker.prices",
            undefined,
            (next) => {
              set(quotes, next);
              set(problem, undefined);
            },
            (error) => {
              if (error?.code !== "Withdrawn") set(problem, error === undefined ? "The prices stopped." : error.message);
            },
          );

        const shown = get(quotes);
        const asOf = shown.length === 0 ? "Waiting for prices…" : `As of ${new Date(shown[0].at).toLocaleTimeString()}`;
        const signed = (change) => (change > 0 ? `+${change.toFixed(2)}` : change.toFixed(2));
        const trend = (change) => (change > 0 ? "up" : change < 0 ? "down" : "");
        return h.main
          .class("ticker")
          .onMount(ref(follow))
          .children(
            h.div
              .class("ticker-body")
              .children(
                h.h1("Ticker"),
                h.p.class("muted small").children(asOf),
                get(problem) === undefined ? null : h.p.class("muted").children(get(problem)),
                h.table(
                  h.thead(h.tr(h.th("Symbol"), h.th("Price"), h.th("Change"))),
                  h.tbody(
                    shown.map((quote) =>
                      h.tr
                        .key(quote.symbol)
                        .children(h.td(quote.symbol), h.td(quote.price.toFixed(2)), h.td.class(trend(quote.change)).children(signed(quote.change))),
                    ),
                  ),
                ),
              ),
          );
      });

      plugin.onCleanup(slots.add(Pages, { id: "ticker", route: TickerRoute, component: TickerPage }));
      plugin.onCleanup(slots.add(Actions, { id: "ticker.show", title: "Show prices", category: "Ticker", run: () => router.navigate(TickerRoute, {}) }));
    },
  });
};
