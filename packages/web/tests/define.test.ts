import { describe, expect, test, vi } from "vitest";
import { Effect, Exit, Scope } from "effect";
import { makeLoader } from "@lemma/core";
import type { Loader, Plugin } from "@lemma/core";
import { defineWebPlugin } from "../src/define.ts";
import { effect, get, ownSignal, ownState, pageState, registry, signal, state } from "../src/reactive.ts";

/** Runs `plugins` on the kernel, as the boot does, and closes it after `body`. */
const run = async (plugins: readonly Plugin[], body: (loader: Loader) => Promise<void>) => {
  const scope = Effect.runSync(Scope.make());
  try {
    const loader = await Effect.runPromise(
      Scope.provide(
        makeLoader({
          source: { resolve: (id) => Effect.succeed(plugins.find((plugin) => plugin.id === id)!) },
          composition: { plugins: Object.fromEntries(plugins.map((plugin) => [plugin.id, {}])) },
        }),
        scope,
      ),
    );
    await body(loader);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
};

const restart = (loader: Loader, id: string) => Effect.runPromise(loader.core.restart(id, { force: true }));

/** What `console.error` was told about a state made in a setup. */
const setupReports = (errors: { readonly mock: { readonly calls: readonly unknown[][] } }) =>
  errors.mock.calls.map(([message]) => String(message)).filter((message) => message.includes("in its setup"));

describe("a web plugin's setup", () => {
  test("keeps its own states until it stops, so a restart leaves none behind", async () => {
    const nodes = () => registry.getNodes().size;
    const before = nodes();
    const kept = defineWebPlugin({
      id: "kept",
      // Each read, as a view or an effect would: a state read is held in the registry.
      setup: () => {
        for (let n = 0; n < 100; n++) ownSignal(n)[0]();
        for (let n = 0; n < 100; n++) get(ownState(n));
      },
    });
    await run([kept], async (loader) => {
      expect(nodes()).toBe(before + 200);
      for (let n = 0; n < 3; n++) await restart(loader, "kept");
      // The registry removes a node a task after its last reader goes.
      await vi.waitFor(() => expect(nodes()).toBe(before + 200));
    });
    await vi.waitFor(() => expect(nodes()).toBe(before));
  });

  test("reports a state it makes, which outlives it, once per plugin, naming what to make instead", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const leaky = defineWebPlugin({
        id: "leaky",
        setup: () => {
          signal(0);
          state(1);
        },
      });
      // A cache the page keeps says so, what the plugin owns ends with it, and an effect's run is no longer its setup.
      const careful = defineWebPlugin({
        id: "careful",
        setup: () => {
          pageState(0);
          ownSignal(1);
          ownState(2);
          effect(() => void ownSignal(3));
        },
      });
      await run([leaky, careful], async (loader) => {
        await restart(loader, "leaky");
        await restart(loader, "careful");
      });
      const reports = setupReports(errors);
      expect(reports).toHaveLength(1);
      expect(reports[0]).toContain('plugin "leaky" made a state in its setup');
      expect(reports[0]).toContain("ownSignal(initial)");
    } finally {
      errors.mockRestore();
    }
  });
});
