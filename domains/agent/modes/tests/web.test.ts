// @vitest-environment happy-dom
import { ModeChannels } from "@lemma/agent";
import { TurnOptionSources } from "@lemma/threads";
import { extendWebPlugin, get, root, set, state } from "@lemma/web";
import type { Slot } from "@lemma/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../src/web.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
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

const mode = (name: string) => ({ name, source: "bundled" });

/** Runs the web half's setup over fakes, with the thread shown in `/a`; each list of modes waits for the test to answer it. */
const start = () => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const added = new Map<string, any[]>();
  const cwd = state<string | undefined>("/a");
  const asked: { readonly args: unknown; readonly done: (value: unknown) => void; readonly fail: (error: unknown) => void }[] = [];
  const services = {
    client: {
      channel: {
        call: (channel: unknown, args: unknown) => {
          expect(channel).toBe(ModeChannels.list);
          const answer = deferred<unknown>();
          asked.push({ args, done: answer.resolve, fail: answer.reject });
          return answer.promise;
        },
      },
    },
    threads: { active: () => undefined, pendingCwd: () => get(cwd), branch: () => [] },
    models: { choose: () => {}, chooseThinking: () => {} },
    slots: { add: (slot: Slot<any>, item: any) => (added.set(slot.name, [...(added.get(slot.name) ?? []), item]), () => {}) },
  };
  const context = {
    id: "agent.modes",
    onCleanup: () => {},
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void fn(...args),
  };
  root((dispose) => {
    ends.push(dispose);
    definition.setup(services, context);
  });
  /** The mode a new thread's first prompt names. */
  const forNew = () => added.get(TurnOptionSources.name)![0].value(undefined) as string | undefined;
  return { asked, cwd, forNew };
};

describe("the mode picker", () => {
  it("offers each folder's own modes, however late another's answer comes", async () => {
    const { asked, cwd, forNew } = start();
    await vi.waitFor(() => expect(asked.map((call) => call.args)).toEqual([{ cwd: "/a" }]));
    set(cwd, "/b");
    await vi.waitFor(() => expect(asked.map((call) => call.args)).toEqual([{ cwd: "/a" }, { cwd: "/b" }]));
    asked[1]!.done({ modes: [mode("work"), mode("review")], default: "review" });
    await vi.waitFor(() => expect(forNew()).toBe("review"));
    // /a's answer, arriving after, is /a's.
    asked[0]!.done({ modes: [mode("work"), mode("plan")], default: "plan" });
    await settled();
    expect(forNew()).toBe("review");
    set(cwd, "/a");
    await vi.waitFor(() => expect(forNew()).toBe("plan"));
  });

  it("keeps no other folder's default when its own list fails", async () => {
    const { asked, cwd, forNew } = start();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    asked[0]!.done({ modes: [mode("work"), mode("plan")], default: "plan" });
    await vi.waitFor(() => expect(forNew()).toBe("plan"));
    set(cwd, "/c");
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    asked[1]!.fail(new Error("no host half"));
    // Nothing is named: the host picks its default for /c.
    await vi.waitFor(() => expect(forNew()).toBeUndefined());
  });
});
