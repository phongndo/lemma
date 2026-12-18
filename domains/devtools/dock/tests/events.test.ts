// @vitest-environment happy-dom
import { get, island, set, state } from "@lemma/web";
import type { ClientService, RouterService } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Line } from "../src/events.ts";
import { EventLog } from "../src/events-view.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
  document.body.innerHTML = "";
});

/** Lets what is under way run on: the microtasks queued now and those they queue, with no timer. */
const settled = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

/** The log kept as `hostEventsPanel` keeps it: the newest 1000 lines, each with the next `seq`. */
const draw = (count: number) => {
  let seq = 0;
  let cleared = 0;
  const changed = (session: string): Line => ({
    seq: ++seq,
    at: 1_000 + seq,
    kind: "event",
    bytes: 10,
    stream: "sessions.changes",
    event: { type: "session-changed", info: { id: session, lastSeq: seq } } as never,
  });
  const delta = (): Line => ({
    seq: ++seq,
    at: 1_000 + seq,
    kind: "event",
    bytes: 10,
    stream: "agent.activity",
    event: { type: "delta", sessionId: "s1", turnId: "t", stepId: "p", event: { type: "text-delta", delta: "x" } } as never,
  });
  const lines = state<readonly Line[]>(Array.from({ length: count }, (_, index) => changed(`s${index % 3}`)));
  const push = (line: Line) => set(lines, (now) => [...(now.length >= 1000 ? now.slice(now.length - 999) : now), line]);
  // Each row with a session asks the router for its link as it is drawn: how many it asked is how many rows were drawn.
  let links = 0;
  const router = { href: () => (links++, "#") } as unknown as RouterService;
  const client = { status: () => ({ state: "connected", generation: 1, attempts: 0 }) } as unknown as ClientService;
  const element = document.createElement("div");
  document.body.append(element);
  const props = {
    client,
    router,
    lines: () => get(lines),
    heard: () => get(lines).at(-1)?.seq ?? cleared,
    clear: () => {
      cleared = seq;
      set(lines, []);
    },
  };
  ends.push(island(EventLog, props, element).dispose);
  const rows = () => element.querySelectorAll("tbody tr[data-row]").length;
  const button = (text: string) => [...element.querySelectorAll("button")].find((candidate) => candidate.textContent?.startsWith(text))!;
  const status = () => element.querySelector(".dt-status")?.textContent ?? "";
  /** How many rows `step` drew, once what it changed shows as `shows` says. */
  const drawn = async (step: () => void, shows: () => void) => {
    await settled();
    links = 0;
    step();
    await vi.waitFor(shows);
    await settled();
    return links;
  };
  return { push, changed, delta, rows, button, status, drawn };
};

describe("the Host events log", () => {
  it("draws no row again for a line that leaves the rows as they were, and only the new row for one shown", async () => {
    const log = draw(100);
    await vi.waitFor(() => expect(log.rows()).toBe(100));
    // A delta is hidden until Deltas is on.
    const hidden = await log.drawn(
      () => log.push(log.delta()),
      () => expect(log.status()).toContain("100 / 101"),
    );
    expect(hidden).toBe(0);
    expect(log.rows()).toBe(100);
    const shown = await log.drawn(
      () => log.push(log.changed("s1")),
      () => expect(log.rows()).toBe(101),
    );
    expect(shown).toBe(1);
  });

  it("draws no row while paused, and counts every line that came, past the 1000 it keeps", async () => {
    const log = draw(990);
    await vi.waitFor(() => expect(log.rows()).toBe(990));
    log.button("Pause").click();
    await vi.waitFor(() => expect(log.button("Paused").textContent).toBe("Paused · 0 new"));
    const whilePaused = await log.drawn(
      () => {
        for (let index = 0; index < 1005; index++) log.push(log.changed("s2"));
      },
      () => expect(log.button("Paused").textContent).toBe("Paused · 1005 new"),
    );
    expect(whilePaused).toBe(0);
    expect(log.rows()).toBe(990);
    // Cleared while paused, it holds nothing, and counts from there.
    log.button("Clear").click();
    await vi.waitFor(() => expect(log.button("Paused").textContent).toBe("Paused · 0 new"));
    expect(log.rows()).toBe(0);
    log.push(log.changed("s0"));
    await vi.waitFor(() => expect(log.button("Paused").textContent).toBe("Paused · 1 new"));
    // Following again, it shows what came.
    log.button("Paused").click();
    await vi.waitFor(() => expect(log.rows()).toBe(1));
  });
});
