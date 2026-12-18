// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import type { ConnectionStatus, Host } from "@lemma/client";
import type { RuntimeEvent, WebComposition, WebFile } from "@lemma/contracts";
import { defineWebPlugin } from "@lemma/web";
import { boot } from "../src/ui/boot.ts";

/** The web half the files hold, and whether its import works yet: the host restarting makes it throw until it is up. */
const notes = vi.hoisted(() => ({ up: false, started: 0 }));
vi.mock("../src/ui/files.ts", async () => {
  const { defineWebPlugin } = await import("@lemma/web");
  const plugin = defineWebPlugin({ id: "notes", setup: () => void notes.started++ });
  return {
    createFileLoader: () => ({
      load: async () =>
        notes.up
          ? { plugins: [{ plugin, source: "user" }], problems: [], retry: false }
          : { plugins: [], problems: ["~/.lemma/plugins/notes.web.mjs: cannot load: the host is restarting"], retry: true },
      styles: () => {},
    }),
  };
});

/** A host with no plugins of its own, whose rows list `files`, and whose connection the test drops and makes again. */
const fakeHost = (files: readonly WebFile[]) => {
  let status: ConnectionStatus = { state: "connected", generation: 1, attempts: 0 };
  const statusListeners = new Set<(status: ConnectionStatus) => void>();
  const composition: WebComposition = { plugins: {}, enabledIn: {}, configIn: {}, files };
  const host = {
    channel: { open: () => () => {} },
    status: () => status,
    onStatus: (listener: (status: ConnectionStatus) => void) => {
      statusListeners.add(listener);
      listener(status);
      return () => void statusListeners.delete(listener);
    },
    onEvent: (_listener: (event: RuntimeEvent) => void) => () => {},
    host: { info: () => new Promise(() => {}), plugins: async () => [] },
    interaction: { list: async () => [] },
    web: { composition: async () => composition },
  };
  return {
    host: host as unknown as Host,
    reconnect: () => {
      status = { state: "connected", generation: status.generation + 1, attempts: 0 };
      for (const listener of statusListeners) listener(status);
    },
  };
};

describe("boot", () => {
  test("a web half whose import failed at boot is imported again by the next apply, with the same rows", async () => {
    const file: WebFile = {
      name: "notes.web.mjs",
      plugin: "notes",
      source: "user",
      kind: "script",
      path: "/plugins/notes.web.mjs",
      url: "/api/web/user@1/notes.web.mjs",
    };
    const pinned = ["settings.plugins", "frame.shell", "frame.pages"].map((id) => defineWebPlugin({ id, setup: () => {} }));
    const { host, reconnect } = fakeHost([file]);
    const element = document.createElement("div");
    document.body.append(element);
    await boot({ host, token: undefined, bundled: pinned, appRoutes: [], api: async () => ({}), contracts: {}, element, safe: false });
    expect(notes.started).toBe(0);

    notes.up = true;
    // The next apply (the first rows' own, or the next connection's) reads the same rows, and imports the file again.
    reconnect();
    await vi.waitFor(() => expect(notes.started).toBe(1));
  });
});
