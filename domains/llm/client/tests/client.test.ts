import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelInfo, ProviderInfo } from "@lemma/llm";
import { ProviderPending } from "@lemma/llm/web";
import type { ModelsService } from "@lemma/llm/web";
import { extendWebPlugin, root } from "@lemma/web";
import plugin from "../src/index.ts";

const deferred = <A>() => {
  let resolve!: (value: A) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

const provider = (id: string): ProviderInfo => ({ id, name: id, configured: true, auth: [] });
const model = (ref: string) => ({ ref }) as unknown as ModelInfo;

interface Call {
  readonly id: string;
  readonly payload: unknown;
  readonly reply: ReturnType<typeof deferred<unknown>>;
}

/** Runs the plugin's setup over fakes, under an owner of its own as the runtime does. Each call waits for the test. */
const start = () => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  const calls: Call[] = [];
  const cleanups: (() => void)[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const report = vi.fn();
  const services = {
    client: {
      follow: () => () => {},
      channel: {
        call: (channel: { readonly id: string }, payload: unknown) => {
          const reply = deferred<unknown>();
          calls.push({ id: channel.id, payload, reply });
          return reply.promise;
        },
      },
    },
    notify: { report, toast: () => 0, dismiss: () => {} },
  };
  const cancelled = vi.fn();
  // The plugin's handle: its timers end as it stops, as the runtime's do.
  const after = vi.fn((ms: number, fn: () => unknown) => {
    const timer = setTimeout(() => (timers.delete(timer), fn()), ms);
    timers.add(timer);
    return () => {
      cancelled();
      clearTimeout(timer);
      timers.delete(timer);
    };
  });
  const context = {
    id: "llm.client",
    onCleanup: (cleanup: () => void) => void cleanups.push(cleanup),
    after,
    action:
      (_name: string, fn: (...args: any[]) => unknown) =>
      (...args: any[]) =>
        void (async () => fn(...args))().catch(report),
  };
  let models!: ModelsService;
  root((dispose) => {
    cleanups.push(dispose);
    models = definition.setup(services, context).models;
  });
  const stop = () => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
  const take = (id: string) => {
    const index = calls.findIndex((call) => call.id === id);
    if (index < 0) throw new Error(`No call to ${id}`);
    return calls.splice(index, 1)[0]!;
  };
  return { models, calls, take, stop, report, after, cancelled };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("llm.client's listing", () => {
  it("keeps a good listing that answers while a later one runs, when the later one fails", async () => {
    const { models, take } = start();
    const first = models.refresh();
    const second = models.refresh();
    take("llm.providers").reply.resolve([provider("openai")]);
    take("llm.models").reply.resolve([model("openai/gpt")]);
    await first;
    expect(models.providers().map((each) => each.id)).toEqual(["openai"]);
    expect(models.providersLoaded()).toBe(true);
    take("llm.providers").reply.reject(new Error("The connection dropped"));
    take("llm.models").reply.reject(new Error("The connection dropped"));
    await expect(second).rejects.toThrow("The connection dropped");
    expect(models.providers().map((each) => each.id)).toEqual(["openai"]);
    expect(models.models().map((each) => each.ref)).toEqual(["openai/gpt"]);
  });

  it("drops an earlier listing that answers after a later one showed", async () => {
    const { models, take } = start();
    const first = models.refresh();
    const second = models.refresh();
    const [olderProviders, olderModels] = [take("llm.providers"), take("llm.models")];
    take("llm.providers").reply.resolve([provider("anthropic")]);
    take("llm.models").reply.resolve([model("anthropic/claude")]);
    await second;
    olderProviders.reply.resolve([provider("openai")]);
    olderModels.reply.resolve([model("openai/gpt")]);
    await first;
    expect(models.providers().map((each) => each.id)).toEqual(["anthropic"]);
    expect(models.models().map((each) => each.ref)).toEqual(["anthropic/claude"]);
  });

  it("waits for a later listing when an earlier one fails while it runs", async () => {
    const { models, take } = start();
    const first = models.refresh();
    const second = models.refresh();
    const [olderProviders, olderModels] = [take("llm.providers"), take("llm.models")];
    olderProviders.reply.reject(new Error("The connection dropped"));
    olderModels.reply.reject(new Error("The connection dropped"));
    take("llm.providers").reply.resolve([provider("anthropic")]);
    take("llm.models").reply.resolve([]);
    await expect(first).resolves.toBeUndefined();
    await second;
    expect(models.providers().map((each) => each.id)).toEqual(["anthropic"]);
  });
});

describe("llm.client's wait for a custom provider to be listed", () => {
  it("waits on the plugin's own timer, and ends as the plugin stops", async () => {
    vi.useFakeTimers();
    const { models, take, stop, after } = start();
    const adding = models.addCustom({ name: "Ollama" } as never);
    const outcome = vi.fn();
    adding.then(
      () => outcome("added"),
      (error: Error) => outcome(error.message),
    );
    take("llm.add-custom").reply.resolve("ollama");
    await vi.advanceTimersByTimeAsync(0);
    expect(after).toHaveBeenCalledWith(5_000, expect.any(Function));
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toHaveBeenCalledWith("Saved Ollama, but the host has not listed it yet");
  });

  it("settles as the host lists it, and cancels its timer", async () => {
    vi.useFakeTimers();
    const { models, take, cancelled } = start();
    const adding = models.addCustom({ name: "Ollama" } as never);
    take("llm.add-custom").reply.resolve("ollama");
    await vi.advanceTimersByTimeAsync(0);
    const listing = models.refresh();
    take("llm.providers").reply.resolve([provider("ollama")]);
    take("llm.models").reply.resolve([]);
    await listing;
    expect((await adding).id).toBe("ollama");
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it("says it is saved but not listed once its time is out", async () => {
    vi.useFakeTimers();
    const { models, take } = start();
    const adding = models.addCustom({ name: "Ollama" } as never);
    const failed = expect(adding).rejects.toBeInstanceOf(ProviderPending);
    take("llm.add-custom").reply.resolve("ollama");
    await vi.advanceTimersByTimeAsync(5_000);
    await failed;
    await expect(adding).rejects.toMatchObject({ id: "ollama", providerName: "Ollama" });
  });
});
