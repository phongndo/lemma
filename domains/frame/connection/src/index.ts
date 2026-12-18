import { createNow } from "@lemma/web/now";
import { ComposerNotices, ThreadHeader } from "@lemma/threads";
import { Client, Slots, defineWebPlugin, view } from "@lemma/web";
import { ConnectionBadge, ConnectionNotice } from "./status.ts";
import styles from "./connection.css?inline";

/**
 * How the connection to the host is doing: a dot in the thread's header, beside its menu (its label is the tooltip),
 * while it is not connected (connected, only a screen reader hears it), and a notice above the composer while it is down.
 */
export default defineWebPlugin({
  id: "frame.connection",
  styles,
  requires: { client: Client, slots: Slots },
  setup: ({ client, slots }) => {
    // Ticks only while a retry is being counted down to.
    const now = createNow(1_000, () => client.status().retryAt !== undefined);
    // Before the thread page's buttons at the header's end, and after its running chip, which comes and goes.
    slots.add(ThreadHeader, {
      id: "connection",
      order: -10,
      side: "end",
      component: view("ConnectionBadge", (h) => ConnectionBadge(h, { status: client.status(), now, compact: true })),
    });
    slots.add(ComposerNotices, { id: "connection", component: view("ConnectionNotice", (h) => ConnectionNotice(h, { status: client.status, now })) });
  },
});
