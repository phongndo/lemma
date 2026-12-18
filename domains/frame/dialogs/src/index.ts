import { createDialogs, Dialogs } from "@lemma/frame";
import { defineWebPlugin } from "@lemma/web";

/**
 * Which dialog shows, and what it is about; each dialog plugin shows itself when it is its turn. A dialog whose subject
 * goes closes (`DialogOpening.holds`).
 */
export default defineWebPlugin({
  id: "frame.dialogs",
  provides: { dialogs: Dialogs },
  setup: () => ({ dialogs: createDialogs() }),
});
