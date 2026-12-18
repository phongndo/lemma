import { describe, expect, it } from "vitest";
import { HostError } from "@lemma/contracts";
import { root } from "@lemma/web";
import type { ClientService } from "@lemma/web";
import { createStops } from "../src/stop.ts";
import type { Stops } from "../src/stop.ts";

/** A promise and what settles it, for a call a test answers when it chooses. */
const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

/** Stops over a fake client: each call waits for the test to answer it. */
const start = () => {
  const calls: { readonly id: string; readonly payload: unknown; readonly reply: ReturnType<typeof deferred<unknown>> }[] = [];
  const call = ((channel: { readonly id: string }, payload: unknown) => {
    const reply = deferred<unknown>();
    calls.push({ id: channel.id, payload, reply });
    return reply.promise;
  }) as unknown as ClientService["channel"]["call"];
  let stops!: Stops;
  // As the plugin's setup makes it: under an owner of its own.
  root(() => {
    stops = createStops(call);
  });
  return { stops, calls };
};

/** Lets the work a settled call started run. */
const microtasks = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("an agent's Stop", () => {
  it("sends once while a stop of that agent runs, and again once it ended", async () => {
    const { stops, calls } = start();
    const first = stops.stop("s1");
    await microtasks();
    expect(stops.stopping("s1")).toBe(true);
    await stops.stop("s1");
    expect(calls.map((each) => each.id)).toEqual(["delegate.stop"]);
    // Another agent stops alongside.
    void stops.stop("s2");
    await microtasks();
    expect(calls.map((each) => each.payload)).toEqual([{ sessionId: "s1" }, { sessionId: "s2" }]);
    calls[0]!.reply.resolve("cancelled");
    await first;
    expect(stops.stopping("s1")).toBe(false);
    expect(stops.stopping("s2")).toBe(true);
    void stops.stop("s1");
    await microtasks();
    expect(calls.map((each) => each.id)).toEqual(["delegate.stop", "delegate.stop", "delegate.stop"]);
  });

  it("cancels the agent's turn when the host serves no delegate.stop", async () => {
    const { stops, calls } = start();
    const stopped = stops.stop("s1");
    await microtasks();
    calls[0]!.reply.reject(new HostError({ code: "NotFound", subject: "delegate.stop", message: 'No channel "delegate.stop"' }));
    await microtasks();
    expect(calls.map((each) => [each.id, each.payload])).toEqual([
      ["delegate.stop", { sessionId: "s1" }],
      ["agent.cancel", { sessionId: "s1" }],
    ]);
    expect(stops.stopping("s1")).toBe(true);
    calls[1]!.reply.resolve(undefined);
    await stopped;
    expect(stops.stopping("s1")).toBe(false);
  });

  it("cancels nothing when delegate.stop fails otherwise, and rejects", async () => {
    const { stops, calls } = start();
    const stopped = stops.stop("s1");
    await microtasks();
    const refused = new HostError({ code: "Withdrawn", subject: "delegate.stop", message: '"delegate.stop" was withdrawn' });
    calls[0]!.reply.reject(refused);
    await expect(stopped).rejects.toBe(refused);
    expect(calls.map((each) => each.id)).toEqual(["delegate.stop"]);
    expect(stops.stopping("s1")).toBe(false);
  });
});
