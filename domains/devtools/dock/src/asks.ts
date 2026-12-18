import { ownSignal } from "@lemma/web";
import type { AskedSubject } from "@lemma/devtools/web";

/**
 * The subjects the dock's panels are asked (`DevtoolsService.show`): the last one of each panel, with a `seq` that
 * rises with each ask, so a panel takes the same subject asked again. Make it in setup: it lasts as long as the plugin.
 */
export const createAsks = () => {
  const [asks, setAsks] = ownSignal<Readonly<Record<string, AskedSubject>>>({});
  let seq = 0;
  return {
    /** Asks `panel` for `subject`. */
    ask: (panel: string, subject: string) => void setAsks((now) => ({ ...now, [panel]: { subject, seq: ++seq } })),
    subject: (panel: string) => asks()[panel]?.subject,
    asked: (panel: string) => asks()[panel],
  };
};
