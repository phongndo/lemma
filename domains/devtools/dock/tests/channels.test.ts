// @vitest-environment happy-dom
import type { ChannelInfo, RuntimeEvent } from "@lemma/contracts";
import { island, root } from "@lemma/web";
import type { ClientService } from "@lemma/web";
import type { DevtoolsService } from "@lemma/devtools/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { channelsPanel } from "../src/channels.ts";
import { panelsOf } from "../src/lazy.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
  document.body.innerHTML = "";
});

/** A promise and what settles it, for a test to answer a call when it chooses. */
const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

const CHANNELS = [
  { id: "sessions.list", kind: "call", source: "sessions.store" },
  { id: "sessions.changes", kind: "stream", source: "sessions.store" },
] as unknown as readonly ChannelInfo[];

describe("the Channels panel", () => {
  it("says a list that failed, shows it while the channels are listed again, and shows what the host says changed", async () => {
    const lists: { readonly done: (value: readonly ChannelInfo[]) => void; readonly fail: (error: unknown) => void }[] = [];
    let connected = () => {};
    let heard = (_event: RuntimeEvent) => {};
    const client = {
      onConnect: (run: () => void) => ((connected = run), () => {}),
      onEvent: (hear: (event: RuntimeEvent) => void) => ((heard = hear), () => {}),
      channel: {
        list: () => {
          const answer = deferred<readonly ChannelInfo[]>();
          lists.push({ done: answer.resolve, fail: answer.reject });
          return answer.promise;
        },
      },
    } as unknown as ClientService;
    // Made as the dock's setup makes it, the panel's view loaded as it is drawn.
    const panel = root(() => channelsPanel(panelsOf(), client, {} as DevtoolsService, () => {}));
    const element = document.createElement("div");
    document.body.append(element);
    ends.push(island(panel.component, {}, element).dispose);
    const list = () => element.querySelector('table[aria-label="Channels"] tbody')?.textContent ?? "";
    await vi.waitFor(() => expect(list()).toContain("Listing the channels…"));
    connected();
    await vi.waitFor(() => expect(lists).toHaveLength(1));
    lists[0]!.fail(new Error("host gone"));
    await vi.waitFor(() => expect(list()).toContain("Listing them failed: host gone"));
    // Connected again: the failure shows until the list comes.
    connected();
    await vi.waitFor(() => expect(lists).toHaveLength(2));
    await settled();
    expect(list()).toContain("Listing them failed: host gone");
    lists[1]!.done(CHANNELS);
    await vi.waitFor(() => expect(list()).toContain("sessions.changes"));
    expect(panel.snapshot?.()).toEqual(CHANNELS);
    heard({ type: "channels-changed", channels: CHANNELS.slice(0, 1) } as RuntimeEvent);
    await vi.waitFor(() => expect(list()).not.toContain("sessions.changes"));
    expect(list()).toContain("sessions.list");
  });
});
