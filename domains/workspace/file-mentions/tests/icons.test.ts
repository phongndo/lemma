import { describe, expect, it } from "vitest";
import type { FileEntry } from "@lemma/workspace";
import { FILE_SEARCH_LIMIT } from "@lemma/workspace";
import { extendWebPlugin, root } from "@lemma/web";
import type { Slot } from "@lemma/web";
import plugin from "../src/index.ts";

/** Runs the plugin's setup over fakes: a search finds `found`. Returns what the composer asks it for. */
const start = () => {
  let definition: any;
  extendWebPlugin(plugin, (given) => ((definition = given), given));
  let found: readonly FileEntry[] = [];
  let source: any;
  const services = {
    client: { connected: () => true, channel: { call: async () => ({ entries: found }) } },
    workspace: { workingDir: () => "/work" },
    slots: { add: (_slot: Slot<any>, item: any) => ((source = item), () => {}) },
  };
  root(() => definition.setup(services, { id: "workspace.file-mentions", config: { trigger: "@", limit: 50, folders: true }, onCleanup: () => {} }));
  /** The icons of the suggestions for files named `names`. */
  const icons = async (names: readonly string[]) => {
    found = names.map((name) => ({ path: `src/${name}`, kind: "file" }) as FileEntry);
    const { suggestions } = await source.suggest("", { signal: new AbortController().signal });
    return suggestions.map((suggestion: { readonly icon: unknown }) => suggestion.icon);
  };
  return { icons };
};

describe("a suggestion's icon", () => {
  it("stays the same for a name as typing asks again, and is not kept for every name ever shown", async () => {
    const { icons } = start();
    const [first] = await icons(["app.ts"]);
    expect((await icons(["app.ts"]))[0]).toBe(first);
    // Two menus' worth of other names later, its icon was let go, and is made again.
    await icons(Array.from({ length: 2 * FILE_SEARCH_LIMIT }, (_, n) => `other-${n}.ts`));
    expect((await icons(["app.ts"]))[0]).not.toBe(first);
  });
});
